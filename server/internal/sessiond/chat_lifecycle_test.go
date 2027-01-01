package sessiond

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/session"
)

type lifecycleFakeChat struct {
	events chan session.ChatEvent
	closes atomic.Int32
}

func newLifecycleFakeChat() *lifecycleFakeChat {
	return &lifecycleFakeChat{events: make(chan session.ChatEvent)}
}

func (f *lifecycleFakeChat) ProviderHandle() string { return "" }
func (f *lifecycleFakeChat) Prompt(context.Context, session.ChatTurn) error {
	return nil
}
func (f *lifecycleFakeChat) Steer(context.Context, string, string) error { return nil }
func (f *lifecycleFakeChat) Cancel(context.Context, string) error        { return nil }
func (f *lifecycleFakeChat) Respond(context.Context, session.ChatResponse) error {
	return nil
}
func (f *lifecycleFakeChat) Commands(context.Context) ([]session.ChatCommand, error) {
	return nil, nil
}
func (f *lifecycleFakeChat) SetPermissionMode(_ context.Context, mode session.ChatPermissionMode) (session.PermissionModeResult, error) {
	return session.PermissionModeResult{Mode: mode, Applied: true}, nil
}
func (f *lifecycleFakeChat) Close(context.Context) error {
	f.closes.Add(1)
	return nil
}
func (f *lifecycleFakeChat) Events() <-chan session.ChatEvent { return f.events }

func newLifecycleTestDaemon(t *testing.T) (*Daemon, string) {
	t.Helper()
	root := t.TempDir()
	hostData := filepath.Join(root, "host")
	d, err := New(Options{
		HostDataDir: hostData,
		RuntimeRoot: filepath.Join(root, "runtime"),
		SlotID:      "slot_test",
		Logger:      slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	d.registry = SlotRegistry{SlotID: d.opts.SlotID}
	spoolDir := filepath.Join(hostData, "sessiond", "spool", d.opts.SlotID)
	if err := os.MkdirAll(spoolDir, 0o700); err != nil {
		t.Fatal(err)
	}
	return d, spoolDir
}

func newLifecycleChatSession(d *Daemon, spoolDir, sessionID, incarnationID string, chat session.ChatSession, closed bool) *chatSession {
	return &chatSession{
		d: d, sessionID: sessionID, incarnationID: incarnationID,
		runtimeID: "rt_" + incarnationID, harness: "claude", chat: chat,
		pending:   make(map[string]PendingRequestInfo),
		spoolPath: filepath.Join(spoolDir, sessionID+".jsonl"),
		closed:    closed,
	}
}

// Replacing a closed chat entry retires it: no stale map entry, the bridge
// chat is closed once, cleanup paths are removed, and the old spool is gone.
func TestChatReplacementRetiresClosedEntryAndCleansSpool(t *testing.T) {
	d, spoolDir := newLifecycleTestDaemon(t)
	const sessionID = "ses_replace"
	const oldIncarnation = "inc_old"
	chat := newLifecycleFakeChat()
	old := newLifecycleChatSession(d, spoolDir, sessionID, oldIncarnation, chat, true)
	providerDir := filepath.Join(d.opts.HostDataDir, "providers", "ephemeral", oldIncarnation)
	if err := os.MkdirAll(providerDir, 0o700); err != nil {
		t.Fatal(err)
	}
	old.cleanupPaths = []string{providerDir}
	if err := os.WriteFile(old.spoolPath, []byte("old-event\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	d.chats[sessionID] = old

	retired, err := d.takeChatForReplacement(sessionID, "inc_new")
	if err != nil {
		t.Fatalf("takeChatForReplacement: %v", err)
	}
	if retired != old {
		t.Fatalf("retired = %p, want %p", retired, old)
	}
	if current := d.chats[sessionID]; current != nil {
		t.Fatalf("stale map entry remains: %+v", current)
	}
	retired.remove()
	if got := chat.closes.Load(); got != 1 {
		t.Fatalf("old chat Close calls = %d, want 1", got)
	}
	if _, err := os.Stat(old.spoolPath); !os.IsNotExist(err) {
		t.Fatalf("old spool was not removed: %v", err)
	}
	if _, err := os.Stat(providerDir); !os.IsNotExist(err) {
		t.Fatalf("old provider cleanup path was not removed: %v", err)
	}
	// A second remove/stop must not close the bridge chat again.
	retired.remove()
	if got := chat.closes.Load(); got != 1 {
		t.Fatalf("old chat Close calls after second remove = %d, want 1", got)
	}
}

// A still-open chat with the same incarnation is a duplicate spawn; a
// different incarnation retires the stale entry.
func TestTakeChatForReplacementOpenEntry(t *testing.T) {
	d, spoolDir := newLifecycleTestDaemon(t)
	const sessionID = "ses_open"
	chat := newLifecycleFakeChat()
	old := newLifecycleChatSession(d, spoolDir, sessionID, "inc_old", chat, false)
	d.chats[sessionID] = old

	if _, err := d.takeChatForReplacement(sessionID, "inc_old"); err == nil ||
		!strings.Contains(err.Error(), "already exists") {
		t.Fatalf("same-incarnation replacement error = %v, want already exists", err)
	}
	if d.chats[sessionID] != old {
		t.Fatal("same-incarnation rejection removed the live entry")
	}
	if got := chat.closes.Load(); got != 0 {
		t.Fatalf("chat.Close calls after rejected replacement = %d, want 0", got)
	}

	retired, err := d.takeChatForReplacement(sessionID, "inc_new")
	if err != nil {
		t.Fatalf("new-incarnation replacement: %v", err)
	}
	if retired != old || d.chats[sessionID] != nil {
		t.Fatalf("retired = %p map = %+v", retired, d.chats[sessionID])
	}
	retired.stopForTest(context.Background())
	if got := chat.closes.Load(); got != 1 {
		t.Fatalf("stale old chat.Close calls = %d, want 1", got)
	}
}

// Closing a chat whose event stream already ended must still close the bridge
// session once; repeated stops are idempotent.
func TestChatSessionStopClosesBridgeOnceEvenAfterStreamClosed(t *testing.T) {
	d, spoolDir := newLifecycleTestDaemon(t)
	chat := newLifecycleFakeChat()
	cs := newLifecycleChatSession(d, spoolDir, "ses_stop", "inc_stop", chat, true)
	if err := cs.stop(context.Background(), true); err != nil {
		t.Fatalf("stop: %v", err)
	}
	if got := chat.closes.Load(); got != 1 {
		t.Fatalf("chat Close calls = %d, want 1", got)
	}
	if err := cs.stop(context.Background(), true); err != nil {
		t.Fatalf("second stop: %v", err)
	}
	if got := chat.closes.Load(); got != 1 {
		t.Fatalf("chat Close calls after second stop = %d, want 1", got)
	}
}

// A late markClosed from an old incarnation must not disturb the new
// incarnation installed for the same session ID.
func TestLateOldMarkClosedDoesNotDisturbNewIncarnation(t *testing.T) {
	d, spoolDir := newLifecycleTestDaemon(t)
	const sessionID = "ses_late"
	oldChat := newLifecycleFakeChat()
	old := newLifecycleChatSession(d, spoolDir, sessionID, "inc_old", oldChat, true)
	d.chats[sessionID] = old
	retired, err := d.takeChatForReplacement(sessionID, "inc_new")
	if err != nil || retired != old {
		t.Fatalf("retired = %p err=%v", retired, err)
	}
	retired.remove()

	newChat := newLifecycleFakeChat()
	replacement := newLifecycleChatSession(d, spoolDir, sessionID, "inc_new", newChat, false)
	d.chats[sessionID] = replacement
	if err := os.WriteFile(replacement.spoolPath, []byte("new-event\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Simulate a markClosed callback from the old incarnation arriving after
	// the replacement was installed: it must not touch the new entry.
	retired.mu.Lock()
	retired.closed = false
	retired.mu.Unlock()
	retired.markClosed("late_old_close")

	if current := d.chats[sessionID]; current != replacement {
		t.Fatalf("late old markClosed changed the map: %+v", current)
	}
	replacement.mu.Lock()
	replacementClosed := replacement.closed
	replacement.mu.Unlock()
	if replacementClosed {
		t.Fatal("late old markClosed marked the new incarnation closed")
	}
	if got := newChat.closes.Load(); got != 0 {
		t.Fatalf("new chat Close calls = %d, want 0", got)
	}
	data, err := os.ReadFile(replacement.spoolPath)
	if err != nil || string(data) != "new-event\n" {
		t.Fatalf("new spool changed: %q err=%v", string(data), err)
	}
	if got, err := d.getChat(sessionID, "inc_new"); err != nil || got != replacement {
		t.Fatalf("getChat new = %p err=%v", got, err)
	}
	if _, err := d.getChat(sessionID, "inc_old"); err == nil {
		t.Fatal("getChat resolved the retired old incarnation")
	}
}

func (c *chatSession) stopForTest(ctx context.Context) {
	_ = c.stop(ctx, true)
}
