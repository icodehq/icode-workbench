package sessiond

import (
	"context"
	"encoding/json"
	"errors"
	"sync"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// ChatAdapters queries the daemon bridge for available chat adapters.
func (c *Client) ChatAdapters(ctx context.Context) ([]session.ChatAdapterInfo, error) {
	var result ChatAdaptersResult
	if err := c.Call(ctx, MethodChatAdapters, map[string]any{}, &result); err != nil {
		return nil, mapClientError(err)
	}
	out := make([]session.ChatAdapterInfo, 0, len(result.Adapters))
	for _, wire := range result.Adapters {
		modes := make([]session.ChatPermissionMode, 0, len(wire.PermissionModes))
		for _, mode := range wire.PermissionModes {
			modes = append(modes, session.ChatPermissionMode(mode))
		}
		out = append(out, session.ChatAdapterInfo{
			Harness: wire.Harness, PermissionModes: modes,
			PermissionModeControl: session.ChatPermissionModeControl(wire.PermissionModeControl),
			Steer:                 wire.Steer, Questions: wire.Questions, Images: wire.Images,
			Models: wire.Models, Commands: wire.Commands, Instructions: wire.Instructions,
		})
	}
	return out, nil
}

func chatSpecFromRequest(req session.ChatOpenRequest) ChatSpec {
	return ChatSpec{
		WorktreePath: req.WorktreePath, Title: req.Title, Harness: req.Harness,
		Launch: ChatLaunchWire{
			Program: req.Launch.Program, Args: append([]string(nil), req.Launch.Args...),
			Env: req.Launch.Env, Cwd: req.Launch.Cwd,
		},
		Model: req.Model, Effort: req.Effort,
		PermissionMode: string(req.PermissionMode), ProviderHandle: req.ProviderHandle,
		Instructions: req.Instructions,
	}
}

// OpenChat spawns a chat session in this slot and returns a ChatSession proxy
// plus the daemon spawn result.
func (c *Client) OpenChat(ctx context.Context, req session.ChatOpenRequest, resume bool, cleanupPaths []string) (*ChatSessionProxy, SpawnResult, error) {
	spec := chatSpecFromRequest(req)
	if resume {
		spec.ProviderHandle = req.ProviderHandle
	}
	var spawned SpawnResult
	err := c.Call(ctx, MethodSessionSpawn, SpawnParams{
		Kind: "chat", SessionID: req.SessionID, IncarnationID: req.IncarnationID,
		Chat: &spec, CleanupPaths: cleanupPaths,
	}, &spawned)
	if err != nil {
		return nil, SpawnResult{}, mapClientError(err)
	}
	c.noteIncarnation(req.SessionID, req.IncarnationID)
	attach, err := c.AttachSession(ctx, req.SessionID, req.IncarnationID, 0)
	if err != nil {
		return nil, SpawnResult{}, mapClientError(err)
	}
	proxy := newChatProxy(c, req.SessionID, req.IncarnationID, spawned.RuntimeID, attach, spawned.ProviderHandle)
	return proxy, spawned, nil
}

// AttachChat reattaches to an existing chat session at sinceSeq.
func (c *Client) AttachChat(ctx context.Context, sessionID, incarnationID string, sinceSeq int64) (*ChatSessionProxy, AttachResult, error) {
	attach, err := c.AttachSession(ctx, sessionID, incarnationID, sinceSeq)
	if err != nil {
		return nil, AttachResult{}, mapClientError(err)
	}
	proxy := newChatProxy(c, sessionID, incarnationID, attach.RuntimeID, attach, attach.ProviderHandle)
	return proxy, attach, nil
}

func mapClientError(err error) error {
	if err == nil {
		return nil
	}
	var rpc *protocol.RPCError
	if errors.As(err, &rpc) {
		return err
	}
	return err
}

// ChatSessionProxy implements session.ChatSession over the daemon protocol.
type ChatSessionProxy struct {
	client        *Client
	sessionID     string
	incarnationID string
	runtimeID     string
	events        chan session.ChatEvent
	done          chan struct{}

	streamClosed bool

	mu             sync.Mutex
	providerHandle string
	streamingTurn  string
	streamingText  string
	closed         bool
	unsubscribe    func()
	lastSeq        int64
}

func newChatProxy(client *Client, sessionID, incarnationID, runtimeID string, attach AttachResult, providerHandle string) *ChatSessionProxy {
	p := &ChatSessionProxy{
		client: client, sessionID: sessionID, incarnationID: incarnationID,
		runtimeID: runtimeID, events: make(chan session.ChatEvent, 2048),
		done: make(chan struct{}), providerHandle: providerHandle,
		streamingTurn: "", streamingText: "",
	}
	if attach.ProviderHandle != "" {
		p.providerHandle = attach.ProviderHandle
	}
	if attach.Streaming != nil {
		p.streamingTurn = attach.Streaming.TurnID
		p.streamingText = attach.Streaming.Text
	}
	var raw <-chan Event
	var unsubscribe func()
	if attach.Closed {
		replayCh := make(chan Event, len(attach.Replay)+1)
		seen := map[int64]bool{}
		for _, ev := range attach.Replay {
			if seen[ev.Seq] {
				continue
			}
			seen[ev.Seq] = true
			replayCh <- ev
		}
		close(replayCh)
		raw = replayCh
		p.streamClosed = true
	} else {
		// Replay from the daemon spool covers every event through NextSeq; the
		// client deduplicates replay + buffered live events by seq.
		var alreadyClosed bool
		raw, unsubscribe, alreadyClosed = client.SubscribeRaw(sessionID, incarnationID, 0, attach.Replay)
		p.streamClosed = alreadyClosed
	}
	p.unsubscribe = unsubscribe
	p.lastSeq = attach.NextSeq
	go p.pump(raw, attach.Closed)
	return p
}

// StreamClosed reports whether the daemon session for this proxy was already
// closed when the proxy attached (or was observed closed at subscribe time).
func (p *ChatSessionProxy) StreamClosed() bool { return p.streamClosed }

func (p *ChatSessionProxy) pump(raw <-chan Event, closeAfterReplay bool) {
	defer func() {
		p.mu.Lock()
		if !p.closed {
			p.closed = true
			close(p.done)
			close(p.events)
		}
		p.mu.Unlock()
	}()
	if p.unsubscribe != nil {
		defer p.unsubscribe()
	}
	for ev := range raw {
		if ev.IncarnationID != "" && ev.IncarnationID != p.incarnationID {
			continue
		}
		p.mu.Lock()
		if ev.Seq > p.lastSeq {
			p.lastSeq = ev.Seq
		}
		p.applyEventLocked(ev)
		p.mu.Unlock()
		select {
		case p.events <- session.ChatEvent{
			Type: ev.Type, TurnID: ev.TurnID, Seq: ev.BridgeSeq, OwnerSeq: ev.Seq, Data: ev.Data,
		}:
		case <-p.done:
			return
		}
	}
	_ = closeAfterReplay
}

func (p *ChatSessionProxy) applyEventLocked(ev Event) {
	var data map[string]any
	if len(ev.Data) > 0 {
		_ = json.Unmarshal(ev.Data, &data)
	}
	switch ev.Type {
	case "session.status":
		if handle, ok := data["providerHandle"].(string); ok && handle != "" {
			p.providerHandle = handle
		}
	case "message.delta":
		if p.streamingTurn == ev.TurnID {
			if text, ok := data["text"].(string); ok {
				if _, sub := data["agentId"]; !sub {
					p.streamingText += text
				}
			}
		}
	case "turn.completed", "turn.failed", "turn.cancelled":
		if p.streamingTurn == ev.TurnID {
			p.streamingTurn = ""
			p.streamingText = ""
		}
	}
}

func (p *ChatSessionProxy) ProviderHandle() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.providerHandle
}

func (p *ChatSessionProxy) Streaming() session.ChatStreaming {
	p.mu.Lock()
	defer p.mu.Unlock()
	return session.ChatStreaming{TurnID: p.streamingTurn, Text: p.streamingText}
}

func (p *ChatSessionProxy) Events() <-chan session.ChatEvent { return p.events }

func (p *ChatSessionProxy) Prompt(ctx context.Context, turn session.ChatTurn) error {
	p.mu.Lock()
	p.streamingTurn = turn.TurnID
	p.streamingText = ""
	p.mu.Unlock()
	err := p.client.Call(ctx, MethodChatPrompt, ChatPromptParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID,
		TurnID: turn.TurnID, Text: turn.Prompt, Attachments: turn.Attachments,
	}, nil)
	if err != nil {
		p.mu.Lock()
		if p.streamingTurn == turn.TurnID {
			p.streamingTurn = ""
			p.streamingText = ""
		}
		p.mu.Unlock()
	}
	return mapClientError(err)
}

func (p *ChatSessionProxy) Steer(ctx context.Context, turnID, text string) error {
	return mapClientError(p.client.Call(ctx, MethodChatSteer, ChatSteerParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, TurnID: turnID, Text: text,
	}, nil))
}

func (p *ChatSessionProxy) Cancel(ctx context.Context, turnID string) error {
	return mapClientError(p.client.Call(ctx, MethodChatCancel, ChatCancelParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, TurnID: turnID,
	}, nil))
}

func (p *ChatSessionProxy) Respond(ctx context.Context, response session.ChatResponse) error {
	var result ChatRespondResult
	err := p.client.Call(ctx, MethodChatRespond, ChatRespondParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID,
		RequestID: response.RequestID, Kind: response.Kind,
		Decision: response.Decision, Answers: response.Answers,
	}, &result)
	if err != nil {
		return mapClientError(err)
	}
	if !result.Accepted {
		return session.ErrChatRequestResolved
	}
	return nil
}

func (p *ChatSessionProxy) Commands(ctx context.Context) ([]session.ChatCommand, error) {
	var result ChatCommandsResult
	if err := p.client.Call(ctx, MethodChatCommands, ChatCommandsParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, Harness: "",
	}, &result); err != nil {
		return nil, mapClientError(err)
	}
	out := make([]session.ChatCommand, 0, len(result.Commands))
	for _, command := range result.Commands {
		out = append(out, session.ChatCommand{
			Name: command.Name, Description: command.Description, Kind: command.Kind,
			ArgumentHint: command.ArgumentHint, Aliases: command.Aliases,
			Builtin: command.Builtin, Path: command.Path, Scope: command.Scope,
		})
	}
	return out, nil
}

func (p *ChatSessionProxy) SetPermissionMode(ctx context.Context, mode session.ChatPermissionMode) (session.PermissionModeResult, error) {
	var result ChatSetPermissionResult
	if err := p.client.Call(ctx, MethodChatSetPermissionMode, ChatSetPermissionParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, Mode: string(mode),
	}, &result); err != nil {
		return session.PermissionModeResult{}, mapClientError(err)
	}
	return session.PermissionModeResult{Mode: session.ChatPermissionMode(result.Mode), Applied: result.Applied}, nil
}

func (p *ChatSessionProxy) StopBackgroundTask(ctx context.Context, taskID string) error {
	return mapClientError(p.client.Call(ctx, MethodChatStopBackground, ChatStopBackgroundParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, TaskID: taskID,
	}, nil))
}

func (p *ChatSessionProxy) Close(ctx context.Context) error {
	err := p.client.Call(ctx, MethodSessionStop, SessionRef{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, Requested: true,
	}, nil)
	if err != nil {
		var rpc *protocol.RPCError
		if errors.As(err, &rpc) && rpc.Data != nil && rpc.Data.Code == "session_not_found" {
			return nil
		}
	}
	return err
}

// AckEvent acknowledges a processed daemon event. The host watchChat calls it
// after durable handling so adoption can buffer until commit.
func (p *ChatSessionProxy) AckEvent(seq int64) {
	if seq <= 0 {
		return
	}
	p.client.Ack(p.sessionID, p.incarnationID, seq)
}

func (p *ChatSessionProxy) RuntimeID() string { return p.runtimeID }

var _ session.ChatSession = (*ChatSessionProxy)(nil)

// OwnerSlotInfo identifies the daemon slot owning this chat session.
func (p *ChatSessionProxy) OwnerSlotInfo() (string, string, int, string) {
	hello := p.client.Hello()
	return hello.SlotID, hello.DaemonVersion, hello.Protocol, p.runtimeID
}
