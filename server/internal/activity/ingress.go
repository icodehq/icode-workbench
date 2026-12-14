package activity

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const activityTokenHeader = "X-ICode-Activity-Token"

type ingress struct {
	server *http.Server
	url    string
}

func validateListenAddr(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return errors.New("must bind a loopback IP")
	}
	return nil
}

func startIngress(addr string, handler http.Handler) (*ingress, error) {
	listener, err := net.Listen("tcp4", addr)
	if err != nil {
		return nil, err
	}
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 2 * time.Second,
		ReadTimeout:       2 * time.Second,
		WriteTimeout:      2 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
	endpoint := &ingress{
		server: server,
		url:    "http://" + listener.Addr().String(),
	}
	go func() {
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			_ = listener.Close()
		}
	}()
	return endpoint, nil
}

func (i *ingress) close() error {
	if i == nil || i.server == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return i.server.Shutdown(ctx)
}

func (s *Service) handleIngress(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	switch {
	case strings.HasPrefix(r.URL.Path, "/v1/activity/claude/"):
		s.handleClaudeHook(w, r)
	case r.URL.Path == "/v1/activity/plugin":
		s.handlePluginSnapshot(w, r)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func (s *Service) handleClaudeHook(w http.ResponseWriter, r *http.Request) {
	eventName := strings.TrimPrefix(r.URL.Path, "/v1/activity/claude/")
	if !KnownHookEvent(eventName) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	record, ok := s.lookupToken(r.Header.Get(activityTokenHeader))
	if !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	body, err := readLimitedBody(w, r.Body, HookPayloadMaxBytes)
	if err != nil {
		// Tool hooks carry the full tool response. Large reads and command
		// output are normal, and the ingress only needs the hook metadata, so
		// record the event without the body instead of failing the hook.
		body = nil
	}
	var payload struct {
		HookEventName   string          `json:"hook_event_name"`
		SessionID       string          `json:"session_id"`
		PromptID        *string         `json:"prompt_id"`
		ToolName        *string         `json:"tool_name"`
		BackgroundTasks json.RawMessage `json:"background_tasks"`
	}
	if len(body) > 0 {
		if err := json.Unmarshal(body, &payload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	}
	if payload.HookEventName != "" && payload.HookEventName != eventName {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	claudeSession := limitedStringPtr(&payload.SessionID, 128)
	s.ingestHook(HookEvent{
		Event:           HookEventName(eventName),
		SessionID:       record.sessionID,
		IncarnationID:   record.incarnationID,
		ClaudeSessionID: claudeSession,
		PromptID:        limitedStringPtr(payload.PromptID, 128),
		ToolName:        limitedStringPtr(payload.ToolName, 64),
		Background:      parseClaudeBackgroundTasks(payload.BackgroundTasks),
		SentAt:          s.nowMillis(),
	})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) handlePluginSnapshot(w http.ResponseWriter, r *http.Request) {
	record, ok := s.lookupToken(r.Header.Get(activityTokenHeader))
	if !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	body, err := readLimitedBody(w, r.Body, PluginPayloadMaxBytes)
	if err != nil {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	var payload struct {
		State     string          `json:"state"`
		Kind      *string         `json:"kind"`
		ToolName  *string         `json:"toolName"`
		Prompt    json.RawMessage `json:"prompt"`
		Message   json.RawMessage `json:"message"`
		Subagents []struct {
			ID       string  `json:"id"`
			Label    string  `json:"label"`
			State    string  `json:"state"`
			ToolName *string `json:"toolName"`
			Kind     *string `json:"kind"`
		} `json:"subagents"`
		SharedServer bool   `json:"sharedServer"`
		SentAt       int64  `json:"sentAt"`
		Seq          uint64 `json:"seq"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	state, ok := parsePluginState(payload.State)
	if !ok {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var subagents []PluginSubagent
	for _, child := range payload.Subagents {
		childState, ok := parseSubagentState(child.State)
		if !ok {
			continue
		}
		subagents = append(subagents, PluginSubagent{
			ID:       limitedString(child.ID, 128),
			Label:    limitedString(child.Label, 160),
			State:    childState,
			ToolName: limitedStringPtr(child.ToolName, 64),
			Kind:     parseAttentionKindPtr(child.Kind),
		})
	}
	s.ingestPlugin(PluginEvent{
		SessionID:     record.sessionID,
		IncarnationID: record.incarnationID,
		State:         state,
		Kind:          parseAttentionKindPtr(payload.Kind),
		ToolName:      limitedStringPtr(payload.ToolName, 64),
		Prompt:        parseOptionalText(payload.Prompt),
		Message:       parseOptionalText(payload.Message),
		Subagents:     subagents,
		SharedServer:  payload.SharedServer,
		SentAt:        payload.SentAt,
		Seq:           payload.Seq,
	})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) lookupToken(token string) (tokenRecord, bool) {
	if token == "" {
		return tokenRecord{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.tokens[token]
	return record, ok
}

func readLimitedBody(w http.ResponseWriter, body io.ReadCloser, limit int64) ([]byte, error) {
	reader := http.MaxBytesReader(w, body, limit)
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	return data, nil
}

func limitedString(value string, limit int) string {
	if len(value) > limit {
		return value[:limit]
	}
	return value
}

func limitedStringPtr(value *string, limit int) *string {
	if value == nil {
		return nil
	}
	trimmed := limitedString(strings.TrimSpace(*value), limit)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func parseAttentionKindPtr(value *string) *AttentionKind {
	if value == nil {
		return nil
	}
	switch AttentionKind(*value) {
	case AttentionPermission, AttentionQuestion:
		kind := AttentionKind(*value)
		return &kind
	default:
		return nil
	}
}

func parsePluginState(value string) (TerminalState, bool) {
	switch TerminalState(value) {
	case TerminalWorking, TerminalWaiting, TerminalIdle, TerminalDone, TerminalError:
		return TerminalState(value), true
	default:
		return "", false
	}
}

func parseSubagentState(value string) (SubagentState, bool) {
	switch SubagentState(value) {
	case SubagentWorking, SubagentWaiting, SubagentIdle, SubagentDone:
		return SubagentState(value), true
	default:
		return "", false
	}
}

func parseOptionalText(raw json.RawMessage) OptionalText {
	if len(raw) == 0 {
		return OptionalText{}
	}
	if string(raw) == "null" {
		return OptionalText{Set: true}
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return OptionalText{}
	}
	return OptionalText{Set: true, Value: &value}
}
