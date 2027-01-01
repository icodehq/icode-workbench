package session

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

type blockingCloseChat struct {
	*fakeChatSession
	closeCalls atomic.Int32
}

func (b *blockingCloseChat) Close(ctx context.Context) error {
	b.closeCalls.Add(1)
	<-ctx.Done()
	return ctx.Err()
}

func seedAdoptedChat(t *testing.T, store *hostdata.Store, target hostdata.WorktreeTarget, sessionID, incarnationID, handle string) {
	t.Helper()
	now := testNow
	if err := store.WithTx(context.Background(), func(tx *hostdata.Tx) error {
		if err := tx.Sessions().Insert(context.Background(), hostdata.Session{
			ID: sessionID, WorktreeID: target.ID, Title: "Adopted chat", Kind: KindChat,
			Harness: "claude", State: hostdata.SessionStateLive, IncarnationID: incarnationID,
			CreatedAt: now, UpdatedAt: now, StartedAt: &now,
		}); err != nil {
			return err
		}
		return tx.Chat().InsertChatSession(context.Background(), hostdata.ChatSession{
			SessionID: sessionID, PermissionMode: hostdata.ChatPermissionFullAccess, ProviderHandle: handle,
		})
	}); err != nil {
		t.Fatal(err)
	}
}

func assertTerminalChatState(t *testing.T, service *Service, store *hostdata.Store, sessionID, incarnationID string, chat *fakeChatSession) {
	t.Helper()
	waitFor(t, "terminal chat cleanup", func() bool {
		rt := service.runtimeFor(sessionID)
		_, ownerErr := store.SessionOwner().Get(context.Background(), sessionID)
		return chat.closeCount() == 1 && rt == nil && ownerErr != nil
	})
	if got := chat.closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
	if rt := service.runtimeFor(sessionID); rt != nil {
		t.Fatalf("runtime still registered for %s: %+v", incarnationID, rt)
	}
	if owner, err := store.SessionOwner().Get(context.Background(), sessionID); err == nil {
		t.Fatalf("owner binding survived terminal row: %+v", owner)
	}
}

// A bridge/daemon session.exited event must close the chat session once, clear
// the runtime, delete the owner binding, and keep the real failure reason.
func TestChatFinalizeExitClosesChatOnceAndClearsState(t *testing.T) {
	const reason = "icode-bridge exited: exit status 1"
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "session.exited", Seq: 1,
		Data: json.RawMessage(`{"reason":"icode-bridge exited: exit status 1"}`)})

	row := waitSessionFailed(t, store, sessionID)
	if row.Error == nil || row.Error.Code != "bridge_exited" || row.Error.Message != reason {
		t.Fatalf("row error = %+v, want %q", row.Error, reason)
	}
	assertTerminalChatState(t, service, store, sessionID, result.Session.IncarnationID, fake)

	// Closing the stream afterwards must not trigger a second close.
	fake.crash()
	time.Sleep(50 * time.Millisecond)
	if got := fake.closeCount(); got != 1 {
		t.Fatalf("chat.Close calls after stream end = %d, want 1", got)
	}
}

// A session.exited without a reason ends the chat as exited but still cleans up
// the runtime, owner binding, and daemon/bridge session exactly once.
func TestChatFinalizeExitWithoutReasonCleansUp(t *testing.T) {
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "session.exited", Seq: 1, Data: json.RawMessage(`{}`)})
	waitFor(t, "session exited finalization", func() bool {
		row, err := store.Sessions().Get(context.Background(), sessionID)
		return err == nil && row.State == hostdata.SessionStateExited
	})
	assertTerminalChatState(t, service, store, sessionID, result.Session.IncarnationID, fake)
}

// A bridge whose session.close hangs must not block terminal chat cleanup past
// the configured bound; the runtime is still cleared and the owner binding
// deleted.
func TestChatFinalizeExitCloseIsBounded(t *testing.T) {
	previous := chatCleanupTimeout
	chatCleanupTimeout = 80 * time.Millisecond
	defer func() { chatCleanupTimeout = previous }()

	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	fake := chat.sessions[0]
	blocking := &blockingCloseChat{fakeChatSession: fake}
	rt := service.runtimeFor(sessionID)
	if rt == nil {
		t.Fatal("runtime missing after launch")
	}
	rt.mu.Lock()
	rt.chat = blocking
	rt.mu.Unlock()

	started := time.Now()
	fake.emit(ChatEvent{Type: "session.exited", Seq: 1,
		Data: json.RawMessage(`{"reason":"bridge hung on close"}`)})
	row := waitSessionFailed(t, store, sessionID)
	if row.Error == nil || row.Error.Message != "bridge hung on close" {
		t.Fatalf("row error = %+v", row.Error)
	}
	waitFor(t, "bounded close runtime cleanup", func() bool {
		_, ownerErr := store.SessionOwner().Get(context.Background(), sessionID)
		return blocking.closeCalls.Load() == 1 && service.runtimeFor(sessionID) == nil && ownerErr != nil
	})
	elapsed := time.Since(started)
	if elapsed < 60*time.Millisecond {
		t.Fatalf("cleanup finished before the close bound: %v", elapsed)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("bounded cleanup took %v", elapsed)
	}
	if got := blocking.closeCalls.Load(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
}

// Stop closes the chat exactly once, is idempotent, and leaves no runtime or
// owner binding behind.
func TestChatStopClosesChatOnceAndIsIdempotent(t *testing.T) {
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	fake := chat.sessions[0]
	stopped, err := service.Stop(context.Background(), sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.State != StateExited || !stopped.ExitRequested || stopped.Error != nil {
		t.Fatalf("stopped = %+v", stopped)
	}
	assertTerminalChatState(t, service, store, sessionID, result.Session.IncarnationID, fake)

	again, err := service.Stop(context.Background(), sessionID)
	if err != nil {
		t.Fatalf("second stop: %v", err)
	}
	if again.State != StateExited || !again.ExitRequested || again.Error != nil {
		t.Fatalf("second stop = %+v", again)
	}
	if got := fake.closeCount(); got != 1 {
		t.Fatalf("chat.Close calls after second stop = %d, want 1", got)
	}
	if owner, err := store.SessionOwner().Get(context.Background(), sessionID); err == nil {
		t.Fatalf("owner binding present after stop: %+v", owner)
	}
}

// A session.exited racing a user Stop must resolve as the requested exit, not
// as a failure, and must not double-close the chat.
func TestChatFinalizeExitDuringStopStaysRequestedExit(t *testing.T) {
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	fake := chat.sessions[0]
	service.markStopRequested(sessionID, result.Session.IncarnationID)
	service.finalizeChatExit(sessionID, result.Session.IncarnationID, map[string]any{"reason": "stop raced the bridge"})

	row, err := store.Sessions().Get(context.Background(), sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if row.State != hostdata.SessionStateExited || !row.ExitRequested || row.Error != nil {
		t.Fatalf("raced row = %+v error=%+v, want requested exited", row, row.Error)
	}
	assertTerminalChatState(t, service, store, sessionID, result.Session.IncarnationID, fake)
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatalf("stop after raced exit: %v", err)
	}
	if got := fake.closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
}

// After a failure-path cleanup the same session ID can be resumed with a new
// incarnation and serve turns again.
func TestChatResumeAfterFinalizeExit(t *testing.T) {
	const reason = "bridge session failed"
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	failedChat := chat.sessions[0]
	failedChat.emit(ChatEvent{Type: "session.exited", Seq: 1,
		Data: json.RawMessage(`{"reason":"bridge session failed"}`)})
	row := waitSessionFailed(t, store, sessionID)
	if row.Error == nil || row.Error.Message != reason {
		t.Fatalf("row error = %+v", row.Error)
	}
	assertTerminalChatState(t, service, store, sessionID, result.Session.IncarnationID, failedChat)

	resumed, err := service.Resume(context.Background(), sessionID)
	if err != nil {
		t.Fatalf("resume after failure: %v", err)
	}
	if resumed.Session.State != StateLive || resumed.Session.IncarnationID == result.Session.IncarnationID {
		t.Fatalf("resumed = %+v", resumed.Session)
	}
	if len(chat.opened) != 2 || chat.opened[1].ProviderHandle != "handle-1" {
		t.Fatalf("resume opens = %+v", chat.opened)
	}
	nextChat := chat.sessions[1]
	turnID, err := service.PromptChat(context.Background(), sessionID, "after cleanup")
	if err != nil {
		t.Fatalf("prompt after resume: %v", err)
	}
	nextChat.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	nextChat.emit(ChatEvent{Type: "turn.completed", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, sessionID, turnID, "completed")
	if got := failedChat.closeCount(); got != 1 {
		t.Fatalf("old chat.Close calls = %d, want 1", got)
	}
	if got := nextChat.closeCount(); got != 0 {
		t.Fatalf("new chat.Close calls = %d, want 0", got)
	}
}

// An adopted session whose stream ends unexpectedly runs the same cleanup:
// row failed with the real fallback reason, chat closed once, runtime and owner
// binding cleared.
func TestAdoptedChatWatcherFallbackClosesChatOnce(t *testing.T) {
	const sessionID = "ses_adopted_fallback"
	const incarnationID = "inc_adopted_fallback"
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	seedAdoptedChat(t, store, target, sessionID, incarnationID, "handle-adopted")
	adopted := newFakeChatSession(sessionID, "handle-adopted")
	runtimeChat := newFakeChatRuntime()
	service := newChatTestServiceWith(t, dataDir, store, target, runtimeChat, func(opts *Options) {
		opts.Adoptions = []Adoption{{SessionID: sessionID, IncarnationID: incarnationID, Chat: adopted}}
	})
	waitFor(t, "adopted runtime and owner binding", func() bool {
		rt := service.runtimeFor(sessionID)
		owner, err := store.SessionOwner().Get(context.Background(), sessionID)
		return rt != nil && rt.chat == adopted && err == nil && owner.IncarnationID == incarnationID
	})

	adopted.crash()
	row := waitSessionFailed(t, store, sessionID)
	if row.Error == nil || row.Error.Code != "bridge_exited" ||
		row.Error.Message != "the bridge session ended unexpectedly" {
		t.Fatalf("failed row = %+v error=%+v", row, row.Error)
	}
	assertTerminalChatState(t, service, store, sessionID, incarnationID, adopted)
}

// An adopted session whose stream is already closed when the host adopts it
// must be finalized and cleaned up; the owner binding recorded during adoption
// must not survive the terminal row.
func TestAdoptedChatAlreadyClosedStreamCleansUp(t *testing.T) {
	const sessionID = "ses_adopted_closed"
	const incarnationID = "inc_adopted_closed"
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	seedAdoptedChat(t, store, target, sessionID, incarnationID, "handle-adopted")
	adopted := newFakeChatSession(sessionID, "handle-adopted")
	adopted.crash()
	runtimeChat := newFakeChatRuntime()
	service := newChatTestServiceWith(t, dataDir, store, target, runtimeChat, func(opts *Options) {
		opts.Adoptions = []Adoption{{SessionID: sessionID, IncarnationID: incarnationID, Chat: adopted}}
	})
	row := waitSessionFailed(t, store, sessionID)
	if row.Error == nil || row.Error.Code != "bridge_exited" {
		t.Fatalf("failed row = %+v error=%+v", row, row.Error)
	}
	assertTerminalChatState(t, service, store, sessionID, incarnationID, adopted)
}

// A session.exited event on an adopted session closes it through the same
// cleanup rule and deletes the owner binding.
func TestAdoptedChatFinalizeExitCleansUp(t *testing.T) {
	const sessionID = "ses_adopted_exit"
	const incarnationID = "inc_adopted_exit"
	const reason = "adopted bridge exited"
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	seedAdoptedChat(t, store, target, sessionID, incarnationID, "handle-adopted")
	adopted := newFakeChatSession(sessionID, "handle-adopted")
	runtimeChat := newFakeChatRuntime()
	service := newChatTestServiceWith(t, dataDir, store, target, runtimeChat, func(opts *Options) {
		opts.Adoptions = []Adoption{{SessionID: sessionID, IncarnationID: incarnationID, Chat: adopted}}
	})
	waitFor(t, "adopted runtime and owner binding", func() bool {
		rt := service.runtimeFor(sessionID)
		owner, err := store.SessionOwner().Get(context.Background(), sessionID)
		return rt != nil && rt.chat == adopted && err == nil && owner.IncarnationID == incarnationID
	})
	adopted.emit(ChatEvent{Type: "session.exited", Seq: 1,
		Data: json.RawMessage(`{"reason":"adopted bridge exited"}`)})
	row := waitSessionFailed(t, store, sessionID)
	if row.Error == nil || row.Error.Code != "bridge_exited" || row.Error.Message != reason {
		t.Fatalf("failed row = %+v error=%+v", row, row.Error)
	}
	assertTerminalChatState(t, service, store, sessionID, incarnationID, adopted)
}

// Host restart recovery marks non-adopted active rows unavailable; their owner
// bindings must be removed so no terminal row keeps a binding.
func TestRecoveryRemovesStaleOwnerBinding(t *testing.T) {
	const sessionID = "ses_recover_owner"
	const incarnationID = "inc_recover_owner"
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	seedAdoptedChat(t, store, target, sessionID, incarnationID, "handle-recover")
	if err := store.SessionOwner().Upsert(context.Background(), hostdata.SessionOwnerRuntime{
		SessionID: sessionID, IncarnationID: incarnationID,
		SlotID: "slot_old", DaemonVersion: "1.0.0", DaemonProtocol: 1, RuntimeID: "rt_old",
	}); err != nil {
		t.Fatal(err)
	}
	runtimeChat := newFakeChatRuntime()
	_ = newChatTestServiceWith(t, dataDir, store, target, runtimeChat, nil)
	row, err := store.Sessions().Get(context.Background(), sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if row.State != hostdata.SessionStateUnavailable || row.Error == nil || row.Error.Code != "host_restarted" {
		t.Fatalf("recovered row = %+v error=%+v", row, row.Error)
	}
	if owner, err := store.SessionOwner().Get(context.Background(), sessionID); err == nil {
		t.Fatalf("owner binding survived unavailable row: %+v", owner)
	}
}
