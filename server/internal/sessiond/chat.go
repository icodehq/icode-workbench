package sessiond

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

type chatSession struct {
	d             *Daemon
	sessionID     string
	incarnationID string
	runtimeID     string
	harness       string
	title         string
	chat          session.ChatSession
	cleanupPaths  []string
	startedAt     time.Time

	mu             sync.Mutex
	seq            int64
	events         []Event
	spoolBytes     int64
	spoolPath      string
	closed         bool
	closedReason   string
	overflowed     bool
	pending        map[string]PendingRequestInfo
	providerHandle string
	streamingTurn  string
	streamingText  string
	stopRequested  bool
	chatClosed     bool
	stopping       bool
	stopDone       chan struct{}
}

// takeChatForReplacement removes an existing chat session for sessionID so a
// new incarnation can be installed. A still-open chat with the same
// incarnation is a duplicate spawn; every other old entry is retired.
func (d *Daemon) takeChatForReplacement(sessionID, incarnationID string) (*chatSession, error) {
	d.sessionsMu.Lock()
	defer d.sessionsMu.Unlock()
	old := d.chats[sessionID]
	if old == nil {
		return nil, nil
	}
	old.mu.Lock()
	closed := old.closed
	oldIncarnation := old.incarnationID
	old.mu.Unlock()
	if oldIncarnation == incarnationID && !closed {
		return nil, protocol.Errorf("session_exists", "chat session already exists in this slot")
	}
	delete(d.chats, sessionID)
	return old, nil
}

func (d *Daemon) spawnChat(params SpawnParams) (*chatSession, error) {
	if d.chatRuntime == nil {
		return nil, protocol.Errorf("chat_unavailable", "iCode bridge runtime is not configured")
	}
	// Retire the previous incarnation before opening the new one. The bridge
	// keys sessions by ID, so a lingering old entry would reject the resume
	// and could leave its bridge session and child process alive.
	retired, err := d.takeChatForReplacement(params.SessionID, params.IncarnationID)
	if err != nil {
		return nil, err
	}
	if retired != nil {
		retired.remove()
		_ = d.writeRegistry()
	}
	spec := params.Chat
	launch := session.ChatLaunchSpec{
		Program: spec.Launch.Program, Args: append([]string(nil), spec.Launch.Args...),
		Env: spec.Launch.Env, Cwd: spec.Launch.Cwd,
	}
	req := session.ChatOpenRequest{
		SessionID: params.SessionID, IncarnationID: params.IncarnationID,
		WorktreePath: spec.WorktreePath, Title: spec.Title, Harness: spec.Harness,
		Launch: launch, Model: spec.Model, Effort: spec.Effort,
		PermissionMode: session.ChatPermissionMode(spec.PermissionMode),
		ProviderHandle: spec.ProviderHandle, Instructions: spec.Instructions,
	}
	var chat session.ChatSession
	if spec.ProviderHandle == "" {
		chat, err = d.chatRuntime.Open(context.Background(), req)
	} else {
		chat, err = d.chatRuntime.Resume(context.Background(), req)
	}
	if err != nil {
		return nil, chatError(err)
	}
	spoolDir := filepath.Join(d.opts.HostDataDir, "sessiond", "spool", d.opts.SlotID)
	if err := os.MkdirAll(spoolDir, 0o700); err != nil {
		_ = chat.Close(context.Background())
		return nil, err
	}
	c := &chatSession{
		d: d, sessionID: params.SessionID, incarnationID: params.IncarnationID,
		runtimeID: "rt_" + randomHex(8), harness: spec.Harness, title: spec.Title,
		chat: chat, cleanupPaths: append([]string(nil), params.CleanupPaths...),
		startedAt: runtime.NowUTC(), pending: make(map[string]PendingRequestInfo),
		spoolPath: filepath.Join(spoolDir, params.SessionID+".jsonl"),
	}
	if h := chat.ProviderHandle(); h != "" {
		c.providerHandle = h
	}
	d.sessionsMu.Lock()
	if current := d.chats[params.SessionID]; current != nil {
		d.sessionsMu.Unlock()
		_ = chat.Close(context.Background())
		return nil, protocol.Errorf("session_exists", "chat session already exists in this slot")
	}
	d.chats[params.SessionID] = c
	d.sessionsMu.Unlock()
	go c.readEvents()
	return c, nil
}

func chatError(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, session.ErrChatTurnActive):
		return protocol.Errorf("chat_turn_active", err.Error())
	case errors.Is(err, session.ErrChatTurnNotActive):
		return protocol.Errorf("chat_turn_not_active", err.Error())
	case errors.Is(err, session.ErrChatRequestNotFound):
		return protocol.Errorf("chat_request_not_found", err.Error())
	case errors.Is(err, session.ErrChatRequestResolved):
		return protocol.Errorf("chat_request_resolved", err.Error())
	case errors.Is(err, session.ErrChatUnavailable):
		return protocol.Errorf("chat_unavailable", err.Error())
	case errors.Is(err, session.ErrUnsupportedPermissionMode):
		return protocol.Errorf("unsupported_permission_mode", err.Error())
	default:
		return protocol.Errorf("chat_unavailable", err.Error())
	}
}

func (c *chatSession) readEvents() {
	for event := range c.chat.Events() {
		c.handleChatEvent(event)
	}
	if h := c.chat.ProviderHandle(); h != "" {
		c.mu.Lock()
		if c.providerHandle == "" {
			c.providerHandle = h
		}
		c.mu.Unlock()
	}
	c.markClosed("")
}

func (c *chatSession) handleChatEvent(event session.ChatEvent) {
	var data map[string]any
	if len(event.Data) > 0 {
		_ = json.Unmarshal(event.Data, &data)
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.seq++
	e := Event{
		SessionID: c.sessionID, IncarnationID: c.incarnationID, Seq: c.seq,
		BridgeSeq: event.Seq, Type: event.Type, TurnID: event.TurnID,
		Data: append(json.RawMessage(nil), event.Data...),
	}
	c.updateStateLocked(event, data)
	c.events = append(c.events, e)
	c.spoolBytes += int64(len(e.Data) + len(e.Type) + len(e.TurnID) + 64)
	overflow := c.spoolBytes > c.d.opts.SpoolMaxBytes
	if overflow {
		c.overflowed = true
	}
	c.mu.Unlock()
	c.appendSpool(e)
	if overflow {
		c.mu.Lock()
		c.closedReason = "journal_overflow"
		seq := c.seq + 1
		c.seq = seq
		reason := "session owner event spool exceeded quota"
		exitEvent := Event{
			SessionID: c.sessionID, IncarnationID: c.incarnationID, Seq: seq,
			Type: "session.exited", Data: mustJSON(map[string]any{"reason": reason, "code": "journal_overflow"}),
		}
		c.events = append(c.events, exitEvent)
		c.mu.Unlock()
		c.appendSpool(exitEvent)
		c.d.broadcast(NotifyEvent, exitEvent)
		go func() {
			_ = c.chat.Close(context.Background())
			c.markClosed("journal_overflow")
		}()
		return
	}
	c.d.broadcast(NotifyEvent, e)
}

func (c *chatSession) updateStateLocked(event session.ChatEvent, data map[string]any) {
	switch event.Type {
	case "session.status":
		if handle, ok := data["providerHandle"].(string); ok && handle != "" {
			c.providerHandle = handle
		}
	case "permission.requested", "question.requested":
		requestID, _ := data["requestId"].(string)
		if requestID == "" {
			return
		}
		kind := "permission"
		if event.Type == "question.requested" {
			kind = "question"
		}
		c.pending[requestID] = PendingRequestInfo{
			RequestID: requestID, Kind: kind, TurnID: event.TurnID,
			Payload: append(json.RawMessage(nil), event.Data...), State: "pending",
		}
	case "permission.resolved", "question.resolved":
		if requestID, _ := data["requestId"].(string); requestID != "" {
			delete(c.pending, requestID)
		}
	case "message.delta":
		if c.streamingTurn == event.TurnID {
			if text, ok := data["text"].(string); ok {
				if _, sub := data["agentId"]; !sub {
					c.streamingText += text
				}
			}
		}
	case "turn.completed", "turn.failed", "turn.cancelled":
		if c.streamingTurn == event.TurnID {
			c.streamingTurn = ""
			c.streamingText = ""
		}
	}
}

func (c *chatSession) appendSpool(event Event) {
	line, err := json.Marshal(event)
	if err != nil {
		return
	}
	file, err := os.OpenFile(c.spoolPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		c.d.logger.Warn("sessiond spool append failed", "session", c.sessionID, "error", err)
		return
	}
	_, _ = file.Write(append(line, '\n'))
	_ = file.Close()
}

func (c *chatSession) rewriteSpoolLocked() {
	if c.spoolPath == "" {
		return
	}
	if len(c.events) == 0 {
		_ = os.Remove(c.spoolPath)
		c.spoolBytes = 0
		return
	}
	var b strings.Builder
	var bytes int64
	for _, event := range c.events {
		line, err := json.Marshal(event)
		if err != nil {
			continue
		}
		b.Write(line)
		b.WriteByte('\n')
		bytes += int64(len(line) + 1)
	}
	_ = writeSpool(c.spoolPath, []byte(b.String()))
	c.spoolBytes = bytes
}

// writeSpool replaces the session spool file without syncing it. Live replay
// comes from the in-memory event list and the spool is rewritten on every ack
// batch, so an fsync per rewrite only stalls the daemon's event loop.
func writeSpool(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".spool-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}

func (c *chatSession) markClosed(reason string) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	if reason != "" && c.closedReason == "" {
		c.closedReason = reason
	}
	c.mu.Unlock()
	c.d.cleanupPaths(c.cleanupPaths)
	c.d.broadcast(NotifyClosed, SessionRef{SessionID: c.sessionID, IncarnationID: c.incarnationID, Reason: reason})
	_ = c.d.writeRegistry()
	c.d.scheduleIdle()
}

func (c *chatSession) providerHandleValue() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.providerHandle
}

func (c *chatSession) info() SessionInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	info := SessionInfo{
		SessionID: c.sessionID, IncarnationID: c.incarnationID, Kind: "chat",
		RuntimeID: c.runtimeID, State: "live", Harness: c.harness, Title: c.title,
		StartedAt: c.startedAt.Format(time.RFC3339), LastSeq: c.seq, Closed: c.closed,
		ProviderHandle: c.providerHandle,
	}
	if c.closed {
		info.State = "exited"
	}
	if c.streamingText != "" {
		info.Streaming = &ChatStreaming{TurnID: c.streamingTurn, Text: c.streamingText}
	}
	if len(c.pending) > 0 {
		for _, req := range c.pending {
			info.PendingRequests = append(info.PendingRequests, req)
		}
		sort.Slice(info.PendingRequests, func(i, j int) bool {
			return info.PendingRequests[i].RequestID < info.PendingRequests[j].RequestID
		})
	}
	return info
}

func (c *chatSession) attach(sinceSeq int64) AttachResult {
	c.mu.Lock()
	defer c.mu.Unlock()
	result := AttachResult{
		SessionID: c.sessionID, IncarnationID: c.incarnationID, Kind: "chat",
		RuntimeID: c.runtimeID, NextSeq: c.seq, Closed: c.closed,
		ProviderHandle: c.providerHandle,
		Activity:       c.d.activitySummary(c.sessionID),
	}
	if c.streamingText != "" {
		result.Streaming = &ChatStreaming{TurnID: c.streamingTurn, Text: c.streamingText}
	}
	for _, req := range c.pending {
		result.PendingRequests = append(result.PendingRequests, req)
	}
	sort.Slice(result.PendingRequests, func(i, j int) bool {
		return result.PendingRequests[i].RequestID < result.PendingRequests[j].RequestID
	})
	for _, event := range c.events {
		if event.Seq > sinceSeq {
			result.Replay = append(result.Replay, event)
		}
	}
	return result
}

func (c *chatSession) ack(throughSeq int64) error {
	c.mu.Lock()
	if throughSeq <= 0 {
		c.mu.Unlock()
		return nil
	}
	kept := c.events[:0]
	var bytes int64
	for _, event := range c.events {
		if event.Seq > throughSeq {
			kept = append(kept, event)
			bytes += int64(len(event.Data) + len(event.Type) + len(event.TurnID) + 64)
		}
	}
	for index := len(kept); index < len(c.events); index++ {
		c.events[index] = Event{}
	}
	c.events = kept
	c.spoolBytes = bytes
	c.rewriteSpoolLocked()
	closed := c.closed
	c.mu.Unlock()
	// A live chat always counts as active, so only a closed session can
	// change the registry's session count when its spool drains.
	if closed {
		go func() {
			_ = c.d.writeRegistry()
			c.d.scheduleIdle()
		}()
	}
	return nil
}

func (c *chatSession) stop(ctx context.Context, requested bool) error {
	if ctx == nil {
		ctx = context.Background()
	}
	c.mu.Lock()
	c.stopRequested = c.stopRequested || requested
	if c.chatClosed {
		c.mu.Unlock()
		c.markClosed("")
		return nil
	}
	if c.stopping {
		done := c.stopDone
		c.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
		}
		return nil
	}
	c.stopping = true
	done := make(chan struct{})
	c.stopDone = done
	c.mu.Unlock()
	// Close even when the event stream already ended locally (for example
	// after a sequence-gap or provider failure): the bridge session and its
	// CLI child can still be alive behind a closed chat.
	err := c.chat.Close(ctx)
	c.mu.Lock()
	c.stopping = false
	c.chatClosed = true
	c.stopDone = nil
	close(done)
	c.mu.Unlock()
	c.markClosed("")
	return chatError(err)
}

func (c *chatSession) remove() {
	_ = c.stop(context.Background(), true)
	c.d.cleanupPaths(c.cleanupPaths)
	_ = os.Remove(c.spoolPath)
}

func (d *Daemon) getChatSession(raw json.RawMessage) (*chatSession, error) {
	var params SessionRef
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid session reference")
	}
	return d.getChat(params.SessionID, params.IncarnationID)
}

func (d *Daemon) chatPrompt(raw json.RawMessage) error {
	var params ChatPromptParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid chat.prompt params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return err
	}
	c.mu.Lock()
	if c.overflowed {
		c.mu.Unlock()
		return protocol.Errorf("journal_overflow", "session owner event spool exceeded quota")
	}
	if c.closed {
		c.mu.Unlock()
		return protocol.Errorf("chat_unavailable", "chat session is closed")
	}
	c.streamingTurn = params.TurnID
	c.streamingText = ""
	c.mu.Unlock()
	err = c.chat.Prompt(context.Background(), session.ChatTurn{
		TurnID: params.TurnID, SessionID: params.SessionID,
		IncarnationID: params.IncarnationID, Prompt: params.Text,
		Attachments: params.Attachments,
	})
	if err != nil {
		c.mu.Lock()
		if c.streamingTurn == params.TurnID {
			c.streamingTurn = ""
			c.streamingText = ""
		}
		c.mu.Unlock()
	}
	return chatError(err)
}

func (d *Daemon) chatSteer(raw json.RawMessage) error {
	var params ChatSteerParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid chat.steer params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return err
	}
	return chatError(c.chat.Steer(context.Background(), params.TurnID, params.Text))
}

func (d *Daemon) chatCancel(raw json.RawMessage) error {
	var params ChatCancelParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid chat.cancel params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return err
	}
	return chatError(c.chat.Cancel(context.Background(), params.TurnID))
}

func (d *Daemon) chatRespond(raw json.RawMessage) (any, error) {
	var params ChatRespondParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid chat.respond params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return nil, err
	}
	response := session.ChatResponse{
		RequestID: params.RequestID, Kind: params.Kind,
		Decision: params.Decision, Answers: params.Answers,
	}
	if err := c.chat.Respond(context.Background(), response); err != nil {
		if errors.Is(err, session.ErrChatRequestNotFound) {
			c.mu.Lock()
			delete(c.pending, params.RequestID)
			c.mu.Unlock()
			return ChatRespondResult{Accepted: false, State: "already_resolved"}, nil
		}
		return nil, chatError(err)
	}
	c.mu.Lock()
	delete(c.pending, params.RequestID)
	c.mu.Unlock()
	return ChatRespondResult{Accepted: true, State: "answered"}, nil
}

func (d *Daemon) chatCommands(raw json.RawMessage) (any, error) {
	var params ChatCommandsParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid chat.commands params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return nil, err
	}
	commands, err := c.chat.Commands(context.Background())
	if err != nil {
		return nil, chatError(err)
	}
	out := make([]CommandInfo, 0, len(commands))
	for _, command := range commands {
		out = append(out, CommandInfo{
			Name: command.Name, Description: command.Description, Kind: command.Kind,
			ArgumentHint: command.ArgumentHint, Aliases: command.Aliases,
			Builtin: command.Builtin, Path: command.Path, Scope: command.Scope,
		})
	}
	return ChatCommandsResult{Commands: out}, nil
}

func (d *Daemon) chatSetPermission(raw json.RawMessage) (any, error) {
	var params ChatSetPermissionParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid chat.setPermissionMode params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return nil, err
	}
	result, err := c.chat.SetPermissionMode(context.Background(), session.ChatPermissionMode(params.Mode))
	if err != nil {
		return nil, chatError(err)
	}
	return ChatSetPermissionResult{Mode: string(result.Mode), Applied: result.Applied}, nil
}

func (d *Daemon) chatStopBackground(raw json.RawMessage) error {
	var params ChatStopBackgroundParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid chat.stopBackgroundTask params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		return err
	}
	if stopper, ok := c.chat.(session.ChatBackgroundTaskStopper); ok {
		return chatError(stopper.StopBackgroundTask(context.Background(), params.TaskID))
	}
	return protocol.Errorf("chat_background_task_unsupported", "background task stop is not supported")
}

func (d *Daemon) activityAck(raw json.RawMessage) error {
	var params ActivityAckParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid activity.ack params")
	}
	d.activity.ClearUnread(params.SessionID)
	return nil
}

var _ = fmt.Sprintf

func (d *Daemon) chatAdapters(raw json.RawMessage) (any, error) {
	if d.chatRuntime == nil {
		return nil, protocol.Errorf("chat_unavailable", "iCode bridge runtime is not configured")
	}
	if err := d.chatRuntime.Start(context.Background()); err != nil {
		return nil, chatError(err)
	}
	adapters := d.chatRuntime.Adapters()
	out := make([]ChatAdapterWire, 0, len(adapters))
	for _, info := range adapters {
		modes := make([]string, 0, len(info.PermissionModes))
		for _, mode := range info.PermissionModes {
			modes = append(modes, string(mode))
		}
		out = append(out, ChatAdapterWire{
			Harness: info.Harness, PermissionModes: modes,
			PermissionModeControl: string(info.PermissionModeControl),
			Steer:                 info.Steer, Questions: info.Questions, Images: info.Images,
			Models: info.Models, Commands: info.Commands, Instructions: info.Instructions,
		})
	}
	return ChatAdaptersResult{Adapters: out}, nil
}
