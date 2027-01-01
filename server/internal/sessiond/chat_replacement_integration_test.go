package sessiond_test

import (
	"context"
	"testing"
	"time"
)

// Replacing a stopped/closed chat with a new incarnation must retire the old
// daemon entry (no stale map entry) while the new chat stays fully usable.
func TestChatReplacementRetiresClosedSession(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	const sessionID = "ses_replace_retire"

	oldProxy := openTestChat(t, client, sessionID, "inc_old", false)
	promptChatTurn(t, oldProxy, sessionID, "inc_old", "trn_old")
	if err := client.StopSession(ctx, sessionID, "inc_old", true); err != nil {
		t.Fatalf("stop old: %v", err)
	}
	waitChatProxyEventsClosed(t, oldProxy, "old incarnation")
	waitClosedEntry := func(incarnationID string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			list, err := client.ListSessions(ctx)
			if err == nil {
				found := false
				for _, info := range list {
					if info.SessionID == sessionID && info.IncarnationID == incarnationID && info.Closed {
						found = true
					}
				}
				if found {
					return
				}
			}
			if time.Now().After(deadline) {
				t.Fatalf("old chat %s/%s not observed closed", sessionID, incarnationID)
			}
			time.Sleep(15 * time.Millisecond)
		}
	}
	waitClosedEntry("inc_old")

	newProxy := openTestChat(t, client, sessionID, "inc_new", true)
	promptChatTurn(t, newProxy, sessionID, "inc_new", "trn_new")

	list, err := client.ListSessions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	entries := 0
	for _, info := range list {
		if info.SessionID != sessionID {
			continue
		}
		entries++
		if info.IncarnationID != "inc_new" || info.Closed {
			t.Fatalf("daemon entry after replacement = %+v", info)
		}
	}
	if entries != 1 {
		t.Fatalf("entries for %s = %d, want 1: %+v", sessionID, entries, list)
	}
	if err := client.StopSession(ctx, sessionID, "inc_new", true); err != nil {
		t.Fatalf("stop new: %v", err)
	}
	waitChatProxyEventsClosed(t, newProxy, "new incarnation")
}

// Resuming immediately after a stop (before the old close path settles) must
// still retire the old entry first so the new incarnation works.
func TestChatReplacementImmediatelyAfterStop(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	const sessionID = "ses_replace_race"

	oldProxy := openTestChat(t, client, sessionID, "inc_old", false)
	promptChatTurn(t, oldProxy, sessionID, "inc_old", "trn_old")
	if err := client.StopSession(ctx, sessionID, "inc_old", true); err != nil {
		t.Fatalf("stop old: %v", err)
	}
	newProxy := openTestChat(t, client, sessionID, "inc_new", true)
	promptChatTurn(t, newProxy, sessionID, "inc_new", "trn_new")
	waitChatProxyEventsClosed(t, oldProxy, "old incarnation")
	if err := client.StopSession(ctx, sessionID, "inc_new", true); err != nil {
		t.Fatalf("stop new: %v", err)
	}
	waitChatProxyEventsClosed(t, newProxy, "new incarnation")
}
