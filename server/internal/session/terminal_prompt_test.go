package session

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

func testWrites(proc *fakeProcess) string {
	proc.mu.Lock()
	defer proc.mu.Unlock()
	return proc.writes.String()
}

func TestSendTerminalPromptPastesAndSubmits(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)

	result, err := env.service.SendTerminalPrompt(context.Background(), snapshot.ID, "Review this line\nSecond note\twith tab", true)
	if err != nil {
		t.Fatalf("SendTerminalPrompt: %v", err)
	}
	if result.Status != "sent" || !result.Pasted || !result.Submitted {
		t.Fatalf("result = %+v", result)
	}
	want := "\x1b[200~Review this line\nSecond note\twith tab\x1b[201~\r"
	if got := testWrites(proc); got != want {
		t.Fatalf("writes = %q, want %q", got, want)
	}
}

func TestSendTerminalPromptPasteOnlyAndSanitizesControls(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)

	result, err := env.service.SendTerminalPrompt(
		context.Background(),
		snapshot.ID,
		"hello\x1b[201~\x07world\r\nnext",
		false,
	)
	if err != nil {
		t.Fatalf("SendTerminalPrompt: %v", err)
	}
	if result.Status != "pasted" || !result.Pasted || result.Submitted {
		t.Fatalf("result = %+v", result)
	}
	if got := testWrites(proc); got != "\x1b[200~hello[201~world\nnext\x1b[201~" {
		t.Fatalf("writes = %q", got)
	}
}

func TestSendTerminalPromptRejectsBusyWaitingAndNonAgents(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)

	env.service.activity.ApplyChat(activity.ChatUpdate{
		SessionID: snapshot.ID, IncarnationID: snapshot.IncarnationID,
		Harness: "claude", State: activity.TerminalWaiting,
	})
	if _, err := env.service.SendTerminalPrompt(context.Background(), snapshot.ID, "prompt", true); !errors.Is(err, ErrAgentNeedsInput) {
		t.Fatalf("waiting error = %v, want ErrAgentNeedsInput", err)
	}
	env.service.activity.ApplyChat(activity.ChatUpdate{
		SessionID: snapshot.ID, IncarnationID: snapshot.IncarnationID,
		Harness: "claude", State: activity.TerminalWorking,
	})
	if _, err := env.service.SendTerminalPrompt(context.Background(), snapshot.ID, "prompt", true); !errors.Is(err, ErrAgentNotReady) {
		t.Fatalf("working error = %v, want ErrAgentNotReady", err)
	}

	shell, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Kind: KindTerminal, Harness: "shell",
	})
	if err != nil {
		t.Fatalf("create shell: %v", err)
	}
	if _, err := env.service.SendTerminalPrompt(context.Background(), shell.Session.ID, "prompt", true); !errors.Is(err, ErrNotAgentSession) {
		t.Fatalf("shell error = %v, want ErrNotAgentSession", err)
	}

}

func TestSendTerminalPromptRejectsChatSession(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	created, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatalf("create chat: %v", err)
	}
	if _, err := service.SendTerminalPrompt(context.Background(), created.Session.ID, "prompt", true); !errors.Is(err, ErrNotTerminalSession) {
		t.Fatalf("chat error = %v, want ErrNotTerminalSession", err)
	}
}

func TestSendTerminalPromptRejectsStoppedAndLeasedInput(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)

	rt := env.service.runtimeFor(snapshot.ID)
	if rt == nil || rt.pty == nil {
		t.Fatal("missing terminal runtime")
	}
	if err := rt.pty.AcquireInput("another-client"); err != nil {
		t.Fatalf("acquire input lease: %v", err)
	}
	if _, err := env.service.SendTerminalPrompt(context.Background(), snapshot.ID, "prompt", true); !errors.Is(err, ptyx.ErrInputLeaseHeld) {
		t.Fatalf("lease error = %v, want ErrInputLeaseHeld", err)
	}
	rt.pty.ReleaseInput("another-client")

	if _, err := env.service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if _, err := env.service.SendTerminalPrompt(context.Background(), snapshot.ID, "prompt", true); !errors.Is(err, ErrSessionNotLive) {
		t.Fatalf("stopped error = %v, want ErrSessionNotLive", err)
	}
}

func TestSendTerminalPromptReportsPartialWhenAgentStartsWorking(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)

	done := make(chan TerminalPromptResult, 1)
	go func() {
		result, err := env.service.SendTerminalPrompt(context.Background(), snapshot.ID, "Review this", true)
		if err != nil {
			t.Errorf("SendTerminalPrompt: %v", err)
			done <- TerminalPromptResult{}
			return
		}
		done <- result
	}()
	// Let the paste land, then make the agent busy before the submit checks.
	deadline := time.Now().Add(time.Second)
	for !strings.Contains(testWrites(proc), "Review this") {
		if time.Now().After(deadline) {
			t.Fatal("paste did not land")
		}
		time.Sleep(2 * time.Millisecond)
	}
	env.service.activity.ApplyChat(activity.ChatUpdate{
		SessionID: snapshot.ID, IncarnationID: snapshot.IncarnationID,
		Harness: "claude", State: activity.TerminalWorking,
	})
	result := <-done
	if result.Status != "partial" || !result.Pasted || result.Submitted || result.Reason != "agent_not_ready" {
		t.Fatalf("result = %+v, want partial agent_not_ready", result)
	}
	if strings.HasSuffix(testWrites(proc), "\r") {
		t.Fatalf("partial paste must not submit: %q", testWrites(proc))
	}
}

func TestSendTerminalPromptCanceledDuringSubmitDelay(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	result, err := env.service.SendTerminalPrompt(ctx, snapshot.ID, "Review this", true)
	if err != nil {
		t.Fatalf("SendTerminalPrompt: %v", err)
	}
	if result.Status != "partial" || !result.Pasted || result.Submitted || result.Reason != "canceled" {
		t.Fatalf("result = %+v, want partial canceled", result)
	}
	if strings.HasSuffix(testWrites(proc), "\r") {
		t.Fatalf("canceled paste must not submit: %q", testWrites(proc))
	}

	if _, err := env.service.SendTerminalPrompt(context.Background(), "ses_missing", "Review this", true); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("missing session error = %v, want ErrSessionNotFound", err)
	}
}

func TestSanitizeTerminalPromptLimits(t *testing.T) {
	clean, err := sanitizeTerminalPrompt("\r\n  hi\x00 there\r\n")
	if err != nil || clean != "hi there" {
		t.Fatalf("clean = %q err=%v", clean, err)
	}
	if _, err := sanitizeTerminalPrompt(" \x1b\x07 "); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("empty error = %v", err)
	}
	if _, err := sanitizeTerminalPrompt(strings.Repeat("x", maxTerminalPromptBytes+1)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("oversize error = %v", err)
	}
	paste := bracketedTerminalPaste("a\nb")
	if string(paste) != "\x1b[200~a\nb\x1b[201~" {
		t.Fatalf("paste = %q", paste)
	}
}
