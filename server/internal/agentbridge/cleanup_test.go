package agentbridge

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/bridgewire"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func readBridgeCalls(t *testing.T, logPath, sessionID string) []string {
	t.Helper()
	data, err := os.ReadFile(logPath)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var methods []string
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		if line == "" {
			continue
		}
		var entry struct {
			Method    string `json:"method"`
			SessionID string `json:"sessionId"`
		}
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("bridge log line %q: %v", line, err)
		}
		if entry.SessionID == sessionID {
			methods = append(methods, entry.Method)
		}
	}
	return methods
}

func countMethod(methods []string, want string) int {
	count := 0
	for _, method := range methods {
		if method == want {
			count++
		}
	}
	return count
}

func openHelperSupervisor(t *testing.T, env []string) *Supervisor {
	t.Helper()
	command, baseEnv := helperCommand()
	supervisor := New(Options{Command: command, Env: append(baseEnv, env...)})
	t.Cleanup(func() { _ = supervisor.Close(context.Background()) })
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := supervisor.Start(ctx); err != nil {
		t.Fatal(err)
	}
	return supervisor
}

// Closing a runtime closes the bridge session once even after fail() already
// closed the local event stream; repeated closes are no-ops.
func TestChatRuntimeCloseClosesBridgeOnce(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "bridge.log")
	supervisor := openHelperSupervisor(t, []string{"GO_WANT_HELPER_BRIDGE_LOG=" + logPath})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	chat, err := supervisor.Open(ctx, session.ChatOpenRequest{
		SessionID: "ses_close_once", IncarnationID: "inc_1", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := chat.Close(ctx); err != nil {
		t.Fatalf("close: %v", err)
	}
	if err := chat.Close(ctx); err != nil {
		t.Fatalf("second close: %v", err)
	}
	if got := countMethod(readBridgeCalls(t, logPath, "ses_close_once"), "session.close"); got != 1 {
		t.Fatalf("bridge session.close calls = %d, want 1", got)
	}
	if rt := supervisor.runtimeFor("ses_close_once"); rt != nil {
		t.Fatalf("runtime still registered: %+v", rt)
	}
}

// A logical failure (sequence gap) closes the local runtime while the bridge
// session may still be alive; the host cleanup Close must still send exactly
// one bridge session.close.
func TestChatRuntimeCloseAfterFailClosesBridgeOnce(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "bridge.log")
	supervisor := openHelperSupervisor(t, []string{"GO_WANT_HELPER_BRIDGE_LOG=" + logPath})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	chat, err := supervisor.Open(ctx, session.ChatOpenRequest{
		SessionID: "ses_fail_close", IncarnationID: "inc_1", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	})
	if err != nil {
		t.Fatal(err)
	}
	rt := chat.(*chatRuntime)
	rt.mu.Lock()
	rt.lastSeq = 10
	rt.mu.Unlock()
	rt.handleEvent(bridgewire.Event{SessionID: "ses_fail_close", Seq: 12, Type: "message.delta"})
	select {
	case <-rt.done:
	case <-time.After(time.Second):
		t.Fatal("sequence gap did not close the runtime")
	}
	for range rt.events {
	}
	if err := chat.Close(ctx); err != nil {
		t.Fatalf("close after fail: %v", err)
	}
	if err := chat.Close(ctx); err != nil {
		t.Fatalf("second close: %v", err)
	}
	if got := countMethod(readBridgeCalls(t, logPath, "ses_fail_close"), "session.close"); got != 1 {
		t.Fatalf("bridge session.close calls = %d, want 1", got)
	}
}

// A bridge that never answers session.close must not block Close past the
// configured bound; it still closes the runtime locally.
func TestChatRuntimeCloseIsBounded(t *testing.T) {
	previous := chatRuntimeCloseTimeout
	chatRuntimeCloseTimeout = 150 * time.Millisecond
	defer func() { chatRuntimeCloseTimeout = previous }()

	supervisor := openHelperSupervisor(t, []string{"GO_WANT_HELPER_BRIDGE_HANG_CLOSE=1"})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	chat, err := supervisor.Open(ctx, session.ChatOpenRequest{
		SessionID: "ses_close_bound", IncarnationID: "inc_1", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	})
	if err != nil {
		t.Fatal(err)
	}
	rt := chat.(*chatRuntime)
	started := time.Now()
	if err := chat.Close(context.Background()); err != nil {
		t.Fatalf("close: %v", err)
	}
	elapsed := time.Since(started)
	if elapsed < 100*time.Millisecond {
		t.Fatalf("close returned before the bound: %v", elapsed)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("close exceeded the bound: %v", elapsed)
	}
	select {
	case <-rt.done:
	default:
		t.Fatal("bounded close did not closeLocal")
	}
	if rt := supervisor.runtimeFor("ses_close_bound"); rt != nil {
		t.Fatalf("runtime still registered: %+v", rt)
	}
}

// A stale bridge session ("session already exists") is closed and the resume
// retried once.
func TestSupervisorResumeSelfHealsExistingBridgeSession(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "bridge.log")
	supervisor := openHelperSupervisor(t, []string{
		"GO_WANT_HELPER_BRIDGE_LOG=" + logPath,
		"GO_WANT_HELPER_BRIDGE_EXISTS_ONCE=ses_heal",
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	chat, err := supervisor.Resume(ctx, session.ChatOpenRequest{
		SessionID: "ses_heal", IncarnationID: "inc_1", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess, ProviderHandle: "handle-1",
	})
	if err != nil {
		t.Fatalf("resume with stale bridge session: %v", err)
	}
	if err := chat.Close(ctx); err != nil {
		t.Fatalf("close: %v", err)
	}
	calls := readBridgeCalls(t, logPath, "ses_heal")
	if len(calls) < 3 || calls[0] != "session.resume" || calls[1] != "session.close" || calls[2] != "session.resume" {
		t.Fatalf("bridge calls = %v, want resume -> close -> resume", calls)
	}
}
