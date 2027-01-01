package agentbridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/session"
)

func TestHelperProcess(t *testing.T) {
	if os.Getenv("GO_WANT_HELPER_BRIDGE") != "1" {
		return
	}
	runFakeBridge()
	os.Exit(0)
}

func runFakeBridge() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	write := func(value any) {
		data, _ := json.Marshal(value)
		fmt.Fprintln(os.Stdout, string(data))
	}
	seq := uint64(0)
	event := func(sessionID, turnID, kind string, data any) {
		seq++
		write(map[string]any{
			"jsonrpc": "2.0",
			"method":  "event",
			"params": map[string]any{
				"sessionId": sessionID, "seq": seq, "type": kind,
				"turnId": turnID, "data": data,
			},
		})
	}
	var pendingPermission string
	var pendingSession string
	var pendingTurn string
	logPath := os.Getenv("GO_WANT_HELPER_BRIDGE_LOG")
	wantExists := os.Getenv("GO_WANT_HELPER_BRIDGE_EXISTS_ONCE")
	hangClose := os.Getenv("GO_WANT_HELPER_BRIDGE_HANG_CLOSE") == "1"
	sessionExistsRejected := false
	logMethod := func(method string, params map[string]any) {
		if logPath == "" || method == "" {
			return
		}
		sessionID, _ := params["sessionId"].(string)
		data, _ := json.Marshal(map[string]any{"method": method, "sessionId": sessionID})
		file, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return
		}
		_, _ = file.Write(append(data, '\n'))
		_ = file.Close()
	}
	for scanner.Scan() {
		var frame map[string]any
		if json.Unmarshal(scanner.Bytes(), &frame) != nil {
			continue
		}
		method, _ := frame["method"].(string)
		id := frame["id"]
		params, _ := frame["params"].(map[string]any)
		sessionID, _ := params["sessionId"].(string)
		logMethod(method, params)
		switch method {
		case "initialize":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"bridgeVersion": "test", "protocol": 1,
				"adapters": []any{map[string]any{
					"harness": "claude", "adapterVersion": "test",
					"capabilities":          map[string]any{"prompt": true, "cancel": true, "permissions": true, "questions": true, "resume": true, "instructions": true},
					"permissionModes":       []string{"ask", "accept-edits", "auto", "full-access"},
					"permissionModeControl": "adapter",
				}},
			}})
		case "session.create", "session.resume":
			if wantExists != "" && wantExists == sessionID && !sessionExistsRejected {
				sessionExistsRejected = true
				write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{
					"code": -32004, "message": "session already exists: " + sessionID,
				}})
				continue
			}
			if out := os.Getenv("GO_WANT_HELPER_BRIDGE_OUT"); out != "" {
				data, _ := json.Marshal(map[string]any{"method": method, "params": params})
				_ = os.WriteFile(out, data, 0o600)
			}
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"sessionId": sessionID, "providerHandle": "handle-1",
				"capabilities": map[string]any{"prompt": true},
			}})
			event(sessionID, "", "session.status", map[string]any{"state": "active", "providerHandle": "handle-1"})
		case "session.prompt":
			turnID, _ := params["turnId"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"turnId": turnID}})
			event(sessionID, turnID, "turn.started", map[string]any{})
			input, _ := params["input"].(map[string]any)
			text, _ := input["text"].(string)
			if strings.Contains(strings.ToLower(text), "permission") {
				pendingPermission = "bridge:1"
				pendingSession = sessionID
				pendingTurn = turnID
				write(map[string]any{"jsonrpc": "2.0", "id": "bridge:1", "method": "permission.request", "params": map[string]any{
					"sessionId": sessionID, "requestId": "perm-1", "turnId": turnID, "title": "Allow?",
				}})
				continue
			}
			event(sessionID, turnID, "message.completed", map[string]any{"messageId": "msg-1", "text": "OK"})
			event(sessionID, turnID, "turn.completed", map[string]any{"stopReason": "end_turn"})
		case "session.setPermissionMode":
			mode, _ := params["mode"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"mode": mode, "applied": true}})
		case "turn.cancel":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		case "session.close":
			if hangClose {
				go func() { select {} }()
				continue
			}
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		default:
			if id == pendingPermission {
				event(pendingSession, pendingTurn, "message.completed", map[string]any{"messageId": "msg-1", "text": "APPROVED"})
				event(pendingSession, pendingTurn, "turn.completed", map[string]any{"stopReason": "end_turn"})
				pendingPermission = ""
			}
		}
	}
}

func helperCommand() ([]string, []string) {
	return []string{os.Args[0], "-test.run=TestHelperProcess", "--"}, []string{"GO_WANT_HELPER_BRIDGE=1"}
}

func nextEvent(t *testing.T, events <-chan session.ChatEvent, kind string) session.ChatEvent {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case event, ok := <-events:
			if !ok {
				t.Fatalf("chat events closed while waiting for %s", kind)
			}
			if event.Type == kind {
				return event
			}
		case <-deadline:
			t.Fatalf("timed out waiting for chat event %s", kind)
		}
	}
}

func TestSupervisorStartBackoff(t *testing.T) {
	supervisor := New(Options{Command: []string{"/nonexistent/icode-bridge-test"}})
	if err := supervisor.Start(context.Background()); err == nil {
		t.Fatal("start with a missing bridge succeeded")
	}
	err := supervisor.Start(context.Background())
	if err == nil || !strings.Contains(err.Error(), "backoff") {
		t.Fatalf("second start = %v", err)
	}
	supervisor.mu.Lock()
	failures := supervisor.failures
	supervisor.mu.Unlock()
	if failures != 1 {
		t.Fatalf("failures = %d", failures)
	}
}

func TestSupervisorOpenPromptAndPermission(t *testing.T) {
	command, env := helperCommand()
	supervisor := New(Options{Command: command, Env: env})
	t.Cleanup(func() { _ = supervisor.Close(context.Background()) })
	if err := supervisor.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(supervisor.Adapters()) != 1 || supervisor.Adapters()[0].Harness != "claude" {
		t.Fatalf("adapters = %+v", supervisor.Adapters())
	}
	chat, err := supervisor.Open(context.Background(), session.ChatOpenRequest{
		SessionID: "ses_1", IncarnationID: "inc_1", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	})
	if err != nil {
		t.Fatal(err)
	}
	if chat.ProviderHandle() != "handle-1" {
		t.Fatalf("handle = %q", chat.ProviderHandle())
	}
	if _, err := chat.SetPermissionMode(context.Background(), session.ChatPermissionAuto); err != nil {
		t.Fatal(err)
	}
	if err := chat.Prompt(context.Background(), session.ChatTurn{
		TurnID: "trn_1", SessionID: "ses_1", IncarnationID: "inc_1", Prompt: "hello",
	}); err != nil {
		t.Fatal(err)
	}
	nextEvent(t, chat.Events(), "message.completed")
	nextEvent(t, chat.Events(), "turn.completed")

	if err := chat.Prompt(context.Background(), session.ChatTurn{
		TurnID: "trn_2", SessionID: "ses_1", IncarnationID: "inc_1", Prompt: "permission please",
	}); err != nil {
		t.Fatal(err)
	}
	request := nextEvent(t, chat.Events(), "permission.requested")
	if request.TurnID != "trn_2" {
		t.Fatalf("permission turn = %q", request.TurnID)
	}
	if err := chat.Respond(context.Background(), session.ChatResponse{
		RequestID: "perm-1", Kind: "permission", Decision: "allow",
	}); err != nil {
		t.Fatal(err)
	}
	nextEvent(t, chat.Events(), "turn.completed")
}

func TestSupervisorHandleExitLogsReasonAndFailsRuntimes(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	supervisor := New(Options{Logger: logger})
	first := newChatRuntime(supervisor, nil, "ses_a", "inc_1", session.ChatAdapterInfo{}, "")
	second := newChatRuntime(supervisor, nil, "ses_b", "inc_1", session.ChatAdapterInfo{}, "")
	supervisor.mu.Lock()
	supervisor.runtime["ses_a"] = first
	supervisor.runtime["ses_b"] = second
	supervisor.mu.Unlock()

	reason := errors.New("icode-bridge exited: exit status 7")
	supervisor.handleExit(reason)

	line := logs.String()
	for _, want := range []string{"bridge exited", "icode-bridge exited: exit status 7", "sessions=2"} {
		if !strings.Contains(line, want) {
			t.Fatalf("log = %q, missing %q", line, want)
		}
	}
	for name, rt := range map[string]*chatRuntime{"ses_a": first, "ses_b": second} {
		select {
		case <-rt.done:
		case <-time.After(time.Second):
			t.Fatalf("%s runtime was not closed", name)
		}
		var exit session.ChatEvent
		for event := range rt.events {
			if event.Type == "session.exited" {
				exit = event
			}
		}
		if exit.Type != "session.exited" {
			t.Fatalf("%s exit event missing", name)
		}
		var data struct {
			Reason string `json:"reason"`
		}
		if err := json.Unmarshal(exit.Data, &data); err != nil {
			t.Fatal(err)
		}
		if data.Reason != reason.Error() {
			t.Fatalf("%s reason = %q, want %q", name, data.Reason, reason.Error())
		}
	}

	supervisor.mu.Lock()
	failures := supervisor.failures
	nextTry := supervisor.nextTry
	supervisor.mu.Unlock()
	if failures != 1 {
		t.Fatalf("failures = %d, want 1", failures)
	}
	if wait := time.Until(nextTry); wait <= 0 || wait > time.Second+200*time.Millisecond {
		t.Fatalf("backoff wait = %v, want ~1s", wait)
	}
}

func TestSupervisorForwardsBotInstructionsAndCapability(t *testing.T) {
	out := filepath.Join(t.TempDir(), "create.json")
	command, env := helperCommand()
	env = append(env, "GO_WANT_HELPER_BRIDGE_OUT="+out)
	supervisor := New(Options{Command: command, Env: env})
	t.Cleanup(func() { _ = supervisor.Close(context.Background()) })
	if err := supervisor.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	adapters := supervisor.Adapters()
	if len(adapters) != 1 || !adapters[0].Instructions {
		t.Fatalf("adapters = %+v", adapters)
	}
	chat, err := supervisor.Open(context.Background(), session.ChatOpenRequest{
		SessionID: "ses_bot", IncarnationID: "inc_bot", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionAsk,
		Model: "claude-opus-4-1", Instructions: "Always be concise.",
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = chat.Close(context.Background())
	raw, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var recorded struct {
		Method string         `json:"method"`
		Params map[string]any `json:"params"`
	}
	if err := json.Unmarshal(raw, &recorded); err != nil {
		t.Fatal(err)
	}
	if recorded.Method != "session.create" || recorded.Params["instructions"] != "Always be concise." ||
		recorded.Params["model"] != "claude-opus-4-1" || recorded.Params["permissionMode"] != "ask" {
		t.Fatalf("recorded create = %s", raw)
	}
}
