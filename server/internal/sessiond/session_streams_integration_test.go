package sessiond_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

func openTestChat(t *testing.T, client *sessiond.Client, sessionID, incarnationID string, resume bool) *sessiond.ChatSessionProxy {
	t.Helper()
	req := session.ChatOpenRequest{
		SessionID: sessionID, IncarnationID: incarnationID, WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	}
	if resume {
		req.ProviderHandle = "handle-1"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	proxy, spawned, err := client.OpenChat(ctx, req, resume, nil)
	if err != nil {
		t.Fatalf("open chat %s/%s: %v", sessionID, incarnationID, err)
	}
	if spawned.RuntimeID == "" {
		t.Fatalf("open chat %s/%s spawned = %+v", sessionID, incarnationID, spawned)
	}
	return proxy
}

func promptChatTurn(t *testing.T, proxy *sessiond.ChatSessionProxy, sessionID, incarnationID, turnID string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := proxy.Prompt(ctx, session.ChatTurn{
		TurnID: turnID, SessionID: sessionID, IncarnationID: incarnationID, Prompt: "hello",
	}); err != nil {
		t.Fatalf("prompt %s/%s: %v", sessionID, incarnationID, err)
	}
	seen := collectChatUntil(t, proxy.Events(), 5*time.Second, func(ev session.ChatEvent) bool {
		if ev.OwnerSeq > 0 {
			proxy.AckEvent(ev.OwnerSeq)
		}
		return ev.Type == "turn.completed" && ev.TurnID == turnID
	})
	if len(seen) == 0 {
		t.Fatalf("no chat events for %s/%s", sessionID, incarnationID)
	}
}

func waitChatProxyEventsClosed(t *testing.T, proxy *sessiond.ChatSessionProxy, label string) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case _, ok := <-proxy.Events():
			if !ok {
				return
			}
		case <-deadline:
			t.Fatalf("%s: chat proxy events did not close", label)
		}
	}
}

// A close of one incarnation on the live host<->slot connection must not latch
// the session ID: resuming the same session with a new incarnation on the same
// client must stay open and deliver events, repeatedly.
func TestChatResumeAfterCloseOnSameClient(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	const sessionID = "ses_resume_latch"
	for cycle := 1; cycle <= 3; cycle++ {
		incarnation := fmt.Sprintf("inc_cycle_%d", cycle)
		resume := cycle > 1
		proxy := openTestChat(t, client, sessionID, incarnation, resume)
		turnID := fmt.Sprintf("trn_cycle_%d", cycle)
		promptChatTurn(t, proxy, sessionID, incarnation, turnID)
		if err := client.StopSession(ctx, sessionID, incarnation, true); err != nil {
			t.Fatalf("cycle %d stop: %v", cycle, err)
		}
		waitChatProxyEventsClosed(t, proxy, fmt.Sprintf("cycle %d", cycle))
	}
}

// A close notification from the previous incarnation racing the resume attach
// must not close the new incarnation's subscription.
func TestChatCloseRaceDoesNotPoisonResume(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	const sessionID = "ses_resume_race"
	oldProxy := openTestChat(t, client, sessionID, "inc_old", false)
	promptChatTurn(t, oldProxy, sessionID, "inc_old", "trn_old")
	if err := client.StopSession(ctx, sessionID, "inc_old", true); err != nil {
		t.Fatalf("stop old: %v", err)
	}
	// Resume immediately so the old incarnation's session.closed may land
	// before, during, or after the new attach.
	newProxy := openTestChat(t, client, sessionID, "inc_new", true)
	promptChatTurn(t, newProxy, sessionID, "inc_new", "trn_new")
	waitChatProxyEventsClosed(t, oldProxy, "old incarnation")
	if err := client.StopSession(ctx, sessionID, "inc_new", true); err != nil {
		t.Fatalf("stop new: %v", err)
	}
	waitChatProxyEventsClosed(t, newProxy, "new incarnation")
}

// Closing session X must not affect session Y on the same connection, and X
// must still be resumable.
func TestChatCloseDoesNotAffectOtherSession(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	proxyX := openTestChat(t, client, "ses_x", "inc_x1", false)
	proxyY := openTestChat(t, client, "ses_y", "inc_y1", false)
	promptChatTurn(t, proxyX, "ses_x", "inc_x1", "trn_x1")
	promptChatTurn(t, proxyY, "ses_y", "inc_y1", "trn_y1")
	if err := client.StopSession(ctx, "ses_x", "inc_x1", true); err != nil {
		t.Fatalf("stop X: %v", err)
	}
	waitChatProxyEventsClosed(t, proxyX, "session X")
	// Y is unaffected.
	promptChatTurn(t, proxyY, "ses_y", "inc_y1", "trn_y2")
	// X resumes on the same connection with a new incarnation.
	proxyX2 := openTestChat(t, client, "ses_x", "inc_x2", true)
	promptChatTurn(t, proxyX2, "ses_x", "inc_x2", "trn_x2")
	if err := client.StopSession(ctx, "ses_y", "inc_y1", true); err != nil {
		t.Fatalf("stop Y: %v", err)
	}
	waitChatProxyEventsClosed(t, proxyY, "session Y")
	if err := client.StopSession(ctx, "ses_x", "inc_x2", true); err != nil {
		t.Fatalf("stop X2: %v", err)
	}
	waitChatProxyEventsClosed(t, proxyX2, "session X2")
}
