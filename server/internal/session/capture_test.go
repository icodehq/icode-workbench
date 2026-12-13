package session_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// TestCaptureChatJournals is opt-in and writes real harness journals for the
// chat UI prototype and contract fixtures.
//
//	ICODE_CAPTURE_DIR=prototype/chat/fixtures \
//	ICODE_CAPTURE_HARNESSES=claude,codex,opencode,pi \
//	ICODE_CAPTURE_SCENARIOS=all \
//	go test ./internal/session -run TestCaptureChatJournals -v
func TestCaptureChatJournals(t *testing.T) {
	dir := os.Getenv("ICODE_CAPTURE_DIR")
	if dir == "" {
		t.Skip("set ICODE_CAPTURE_DIR to write journal fixtures")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	harnesses := splitEnvList(os.Getenv("ICODE_CAPTURE_HARNESSES"), "claude,codex,opencode,pi")
	scenarios := splitEnvList(os.Getenv("ICODE_CAPTURE_SCENARIOS"), "basic")
	for _, harness := range harnesses {
		for _, scenario := range scenarios {
			harness, scenario := harness, scenario
			if !captureSupported(harness, scenario) {
				continue
			}
			t.Run(harness+"/"+scenario, func(t *testing.T) {
				captureScenario(t, dir, harness, scenario)
			})
		}
	}
}

func splitEnvList(value, fallback string) []string {
	if strings.TrimSpace(value) == "" {
		value = fallback
	}
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func captureSupported(harness, scenario string) bool {
	switch scenario {
	case "basic", "reconnect":
		return true
	case "permission", "question", "cancel", "failure":
		return harness == "codex"
	default:
		return false
	}
}

type captureJournal struct {
	Harness    string           `json:"harness"`
	Scenario   string           `json:"scenario"`
	CapturedAt time.Time        `json:"capturedAt"`
	Session    captureSession   `json:"session"`
	Turns      []captureTurn    `json:"turns"`
	Items      []captureItem    `json:"items"`
	Requests   []captureRequest `json:"requests"`
	Events     []captureEvent   `json:"events"`
}

type captureSession struct {
	ID             string `json:"id"`
	Kind           string `json:"kind"`
	State          string `json:"state"`
	Harness        string `json:"harness"`
	PermissionMode string `json:"permissionMode"`
	IncarnationID  string `json:"incarnationId"`
	ErrorCode      string `json:"errorCode,omitempty"`
	ErrorMessage   string `json:"errorMessage,omitempty"`
	ExitRequested  bool   `json:"exitRequested"`
}

type captureTurn struct {
	TurnID       string          `json:"turnId"`
	State        string          `json:"state"`
	Prompt       string          `json:"prompt"`
	StopReason   string          `json:"stopReason,omitempty"`
	ErrorCode    string          `json:"errorCode,omitempty"`
	ErrorMessage string          `json:"errorMessage,omitempty"`
	Usage        json.RawMessage `json:"usage,omitempty"`
	StartedAt    time.Time       `json:"startedAt"`
	EndedAt      *time.Time      `json:"endedAt,omitempty"`
}

type captureItem struct {
	Ordinal       int64           `json:"ordinal"`
	TurnID        string          `json:"turnId"`
	IncarnationID string          `json:"incarnationId"`
	ItemKey       string          `json:"itemKey"`
	Kind          string          `json:"kind"`
	Payload       json.RawMessage `json:"payload,omitempty"`
	CreatedAt     time.Time       `json:"createdAt"`
	UpdatedAt     time.Time       `json:"updatedAt"`
}

type captureRequest struct {
	RequestID  string          `json:"requestId"`
	TurnID     string          `json:"turnId,omitempty"`
	Kind       string          `json:"kind"`
	State      string          `json:"state"`
	Payload    json.RawMessage `json:"payload,omitempty"`
	Response   json.RawMessage `json:"response,omitempty"`
	CreatedAt  time.Time       `json:"createdAt"`
	ResolvedAt *time.Time      `json:"resolvedAt,omitempty"`
}

type captureChatEvent struct {
	Type   string          `json:"type"`
	TurnID string          `json:"turnId,omitempty"`
	Seq    uint64          `json:"seq"`
	Data   json.RawMessage `json:"data,omitempty"`
}

type captureEvent struct {
	Kind          string            `json:"kind"`
	At            time.Time         `json:"at"`
	SessionID     string            `json:"sessionId,omitempty"`
	IncarnationID string            `json:"incarnationId,omitempty"`
	Ordinal       int64             `json:"ordinal,omitempty"`
	Chat          *captureChatEvent `json:"chat,omitempty"`
	State         string            `json:"state,omitempty"`
	ErrorCode     string            `json:"errorCode,omitempty"`
	Activity      *activity.Summary `json:"activity,omitempty"`
}

type captureRecorder struct {
	mu     sync.Mutex
	events []captureEvent
	sub    *session.Subscription
	done   chan struct{}
}

func startCaptureRecorder(t *testing.T, service *session.Service) *captureRecorder {
	t.Helper()
	sub, err := service.Subscribe(4096)
	if err != nil {
		t.Fatal(err)
	}
	recorder := &captureRecorder{sub: sub, done: make(chan struct{})}
	go func() {
		defer close(recorder.done)
		for event := range sub.Events {
			recorder.mu.Lock()
			recorder.events = append(recorder.events, captureSessionEvent(event))
			recorder.mu.Unlock()
		}
	}()
	t.Cleanup(recorder.stop)
	return recorder
}

func (r *captureRecorder) stop() {
	if r == nil || r.sub == nil {
		return
	}
	r.sub.Close()
	<-r.done
	r.sub = nil
}

func (r *captureRecorder) snapshot() []captureEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]captureEvent, len(r.events))
	copy(out, r.events)
	return out
}

func captureSessionEvent(event session.Event) captureEvent {
	out := captureEvent{
		Kind:          captureEventKind(event.Kind),
		At:            event.At,
		SessionID:     event.SessionID,
		IncarnationID: event.IncarnationID,
		Ordinal:       event.Ordinal,
		State:         string(event.State),
	}
	if event.Error != nil {
		out.ErrorCode = event.Error.Code
	}
	if event.Activity != nil {
		summary := *event.Activity
		out.Activity = &summary
	}
	if event.Chat != nil {
		out.Chat = &captureChatEvent{
			Type: event.Chat.Type, TurnID: event.Chat.TurnID,
			Seq: event.Chat.Seq, Data: event.Chat.Data,
		}
	}
	return out
}

func captureEventKind(kind session.EventKind) string {
	switch kind {
	case session.EventStateChanged:
		return "state"
	case session.EventActivityChanged:
		return "activity"
	case session.EventChat:
		return "chat"
	case session.EventRemoved:
		return "removed"
	case session.EventLagged:
		return "lagged"
	default:
		return "unknown"
	}
}

func captureScenario(t *testing.T, dir, harness, scenario string) {
	argv, cfg := captureHarnessConfig(t, harness, scenario)
	command := bridgeE2ECommand(t)
	script := ""
	if scenario == "failure" {
		script = copyBridgeScript(t, command[1])
		command = []string{command[0], script}
	}
	env := newRealBridgeEnv(t, harness, argv, cfg, command)
	recorder := startCaptureRecorder(t, env.service)
	ctx := context.Background()
	var sessionID string

	switch scenario {
	case "basic":
		created := env.create(t, harness, captureProviderID(cfg), session.ChatPermissionFullAccess)
		sessionID = created.ID
		env.promptAndComplete(t, sessionID, "Reply with exactly OK. Do not use tools.")
	case "permission":
		created := env.create(t, "codex", "prv_e2e", session.ChatPermissionAsk)
		sessionID = created.ID
		turnID, err := env.service.PromptChat(ctx, sessionID,
			"Create a file named bridge-capture.txt containing captured using the shell, then reply with exactly DONE.")
		if err != nil {
			t.Fatal(err)
		}
		request, err := env.awaitRequest(sessionID, "permission", "pending", 60*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if err := env.service.RespondChatPermission(ctx, sessionID, request.RequestID, "allow"); err != nil {
			t.Fatal(err)
		}
		if _, err := env.awaitTurn(sessionID, turnID, 120*time.Second); err != nil {
			t.Fatal(err)
		}
	case "question":
		created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)
		sessionID = created.ID
		turnID, err := env.service.PromptChat(ctx, sessionID,
			"Use the request_user_input tool to ask me which word to reply with, offering exactly two options: OK and NO. "+
				"After I answer, reply with exactly the word I chose. Do not use any other tool.")
		if err != nil {
			t.Fatal(err)
		}
		request, err := env.awaitRequest(sessionID, "question", "pending", 90*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if err := env.service.RespondChatQuestion(ctx, sessionID, request.RequestID, []string{"NO"}); err != nil {
			t.Fatal(err)
		}
		if _, err := env.awaitTurn(sessionID, turnID, 120*time.Second); err != nil {
			t.Fatal(err)
		}
	case "cancel":
		created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)
		sessionID = created.ID
		turnID, err := env.service.PromptChat(ctx, sessionID,
			"Write at least 1500 words about distributed systems. Do not use tools.")
		if err != nil {
			t.Fatal(err)
		}
		if err := env.awaitTurnState(sessionID, turnID, "streaming", 60*time.Second); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		if err := env.service.CancelChatTurn(ctx, sessionID, turnID); err != nil {
			t.Fatal(err)
		}
		if _, err := env.awaitTurn(sessionID, turnID, 90*time.Second); err != nil {
			t.Fatal(err)
		}
	case "reconnect":
		created := env.create(t, harness, captureProviderID(cfg), session.ChatPermissionFullAccess)
		sessionID = created.ID
		env.promptAndComplete(t, sessionID, "Reply with exactly OK. Do not use tools.")
		if _, err := env.service.Stop(ctx, sessionID); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(10 * time.Second)
		for {
			if _, err := env.service.Resume(ctx, sessionID); err == nil {
				break
			} else if time.Now().After(deadline) {
				t.Fatalf("resume: %v", err)
			}
			time.Sleep(100 * time.Millisecond)
		}
		env.promptAndComplete(t, sessionID, "Reply with exactly RESUMED. Do not use tools.")
	case "failure":
		created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)
		sessionID = created.ID
		env.promptAndComplete(t, sessionID, "Reply with exactly OK. Do not use tools.")
		killBridgeScript(t, script)
		deadline := time.Now().Add(15 * time.Second)
		for {
			snapshot, err := env.service.Get(ctx, sessionID)
			if err == nil && snapshot.State == session.StateFailed {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("session did not fail: %+v, %v", snapshot, err)
			}
			time.Sleep(100 * time.Millisecond)
		}
	default:
		t.Fatalf("unknown scenario %q", scenario)
	}

	// Let the last persisted event reach the recorder.
	time.Sleep(300 * time.Millisecond)
	recorder.stop()
	journal := captureJournal{
		Harness: harness, Scenario: scenario, CapturedAt: time.Now(),
		Events: recorder.snapshot(),
	}
	page, err := env.history(sessionID)
	if err != nil {
		t.Fatal(err)
	}
	journal.Turns = make([]captureTurn, 0, len(page.Turns))
	for _, turn := range page.Turns {
		var usage json.RawMessage
		if turn.UsageJSON != "" {
			usage = json.RawMessage(turn.UsageJSON)
		}
		journal.Turns = append(journal.Turns, captureTurn{
			TurnID: turn.TurnID, State: turn.State, Prompt: turn.Prompt,
			StopReason: turn.StopReason, ErrorCode: turn.ErrorCode,
			ErrorMessage: turn.ErrorMessage, Usage: usage,
			StartedAt: turn.StartedAt, EndedAt: turn.EndedAt,
		})
	}
	journal.Items = make([]captureItem, 0, len(page.Items))
	for _, item := range page.Items {
		journal.Items = append(journal.Items, captureItem{
			Ordinal: item.Ordinal, TurnID: item.TurnID, IncarnationID: item.IncarnationID,
			ItemKey: item.ItemKey, Kind: item.Kind, Payload: json.RawMessage(item.Payload),
			CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		})
	}
	journal.Requests = make([]captureRequest, 0, len(page.Requests))
	for _, request := range page.Requests {
		var payload, response json.RawMessage
		if request.Payload != "" {
			payload = json.RawMessage(request.Payload)
		}
		if request.Response != "" {
			response = json.RawMessage(request.Response)
		}
		journal.Requests = append(journal.Requests, captureRequest{
			RequestID: request.RequestID, TurnID: request.TurnID, Kind: request.Kind,
			State: request.State, Payload: payload, Response: response,
			CreatedAt: request.CreatedAt, ResolvedAt: request.ResolvedAt,
		})
	}
	snapshot, err := env.service.Get(ctx, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	journal.Session = captureSession{
		ID: snapshot.ID, Kind: string(snapshot.Kind), State: string(snapshot.State),
		Harness: snapshot.Harness, PermissionMode: string(snapshot.PermissionMode),
		IncarnationID: snapshot.IncarnationID, ExitRequested: snapshot.ExitRequested,
	}
	if snapshot.Error != nil {
		journal.Session.ErrorCode = snapshot.Error.Code
		journal.Session.ErrorMessage = snapshot.Error.Message
	}
	data, err := json.MarshalIndent(journal, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(dir, harness+"-"+scenario+".json")
	if err := os.WriteFile(name, append(data, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %s (%d events, %d items, %d turns, %d requests)",
		name, len(journal.Events), len(journal.Items), len(journal.Turns), len(journal.Requests))
}

func captureProviderID(cfg *provider.Config) string {
	if cfg == nil {
		return ""
	}
	return cfg.ID
}

func captureHarnessConfig(t *testing.T, harness, scenario string) ([]string, *provider.Config) {
	switch harness {
	case "claude":
		return []string{e2eBinary(t, "ICODE_E2E_CLAUDE", "claude")}, nil
	case "opencode":
		cfg := deepSeekConfig(t, provider.OpenCode)
		return []string{e2eBinary(t, "ICODE_E2E_OPENCODE", "opencode")}, &cfg
	case "pi":
		cfg := deepSeekConfig(t, provider.Pi)
		return []string{e2eBinary(t, "ICODE_E2E_PI", "pi")}, &cfg
	case "codex":
		cfg := deepSeekConfig(t, provider.Codex)
		argv := []string{e2eBinary(t, "ICODE_E2E_CODEX", "codex")}
		if scenario == "question" {
			argv = append(argv, "-c", "features.default_mode_request_user_input=true")
		}
		return argv, &cfg
	default:
		t.Fatalf("unknown harness %q", harness)
		return nil, nil
	}
}
