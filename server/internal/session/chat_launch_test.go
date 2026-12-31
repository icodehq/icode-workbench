package session

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

func waitSessionFailed(t *testing.T, store *hostdata.Store, sessionID string) hostdata.Session {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		row, err := store.Sessions().Get(context.Background(), sessionID)
		if err == nil && row.State == hostdata.SessionStateFailed {
			return row
		}
		if time.Now().After(deadline) {
			t.Fatalf("session did not fail: %+v err=%v", row, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func singleSessionRow(t *testing.T, store *hostdata.Store) hostdata.Session {
	t.Helper()
	rows, err := store.Sessions().ListAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("sessions = %+v", rows)
	}
	return rows[0]
}

// A chat whose event stream is already dead when launch starts must fail with
// the row's real stored reason (never a fabricated transition error), leave
// the row error untouched, and close the daemon/bridge chat session once.
func TestChatLaunchStreamEndedImmediatelyReturnsRealError(t *testing.T) {
	var providerCloses atomic.Int32
	chat := newFakeChatRuntime()
	chat.prepare = func(s *fakeChatSession) { s.crash() }
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	service := newChatTestServiceWith(t, dataDir, store, target, chat, func(opts *Options) {
		opts.ProviderResolver = fakeResolver{cfg: provider.Config{
			ID: "prv_chat", Harness: provider.Claude, Name: "chat",
			BaseURL: "https://example.invalid", Model: "mock",
			APIKey: provider.NewSecret("sk-chat-secret"),
		}}
		opts.ProviderFiles = countingProviderFiles{closes: &providerCloses}
	})
	_, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat, ProviderID: "prv_chat",
	})
	var launchErr *LaunchError
	if !errors.As(err, &launchErr) {
		t.Fatalf("create error = %v, want *LaunchError", err)
	}
	const wantReason = "the bridge session ended unexpectedly"
	if launchErr.Err == nil || launchErr.Err.Error() != wantReason {
		t.Fatalf("launch cause = %v, want %q", launchErr.Err, wantReason)
	}
	if strings.Contains(err.Error(), "lost live transition") {
		t.Fatalf("fabricated transition error leaked: %v", err)
	}
	row := singleSessionRow(t, store)
	if row.State != hostdata.SessionStateFailed || row.Error == nil ||
		row.Error.Code != "bridge_exited" || row.Error.Message != wantReason {
		t.Fatalf("row = %+v error=%+v", row, row.Error)
	}
	if got := chat.sessions[0].closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
	if got := providerCloses.Load(); got != 1 {
		t.Fatalf("provider close calls = %d, want 1", got)
	}
	if rt := service.runtimeFor(row.ID); rt != nil {
		t.Fatalf("runtime still registered after failed launch: %+v", rt)
	}
	if _, err := store.SessionOwner().Get(context.Background(), row.ID); err == nil {
		t.Fatal("owner runtime row still present after failed launch")
	}
}

// A session.exited reason that arrives in the startup stream is the real
// failure cause for both the launch error and the session row.
func TestChatLaunchSessionExitedPreservesReason(t *testing.T) {
	const wantReason = "icode-bridge exited: exit status 1"
	chat := newFakeChatRuntime()
	chat.prepare = func(s *fakeChatSession) {
		s.emit(ChatEvent{Type: "session.exited", Seq: 1,
			Data: json.RawMessage(`{"reason":"icode-bridge exited: exit status 1"}`)})
		s.crash()
	}
	service, store, target := newChatTestEnv(t, chat)
	_, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	var launchErr *LaunchError
	if !errors.As(err, &launchErr) {
		t.Fatalf("create error = %v, want *LaunchError", err)
	}
	if launchErr.Err == nil || launchErr.Err.Error() != wantReason {
		t.Fatalf("launch cause = %v, want %q", launchErr.Err, wantReason)
	}
	row := singleSessionRow(t, store)
	if row.State != hostdata.SessionStateFailed || row.Error == nil ||
		row.Error.Code != "bridge_exited" || row.Error.Message != wantReason {
		t.Fatalf("row = %+v error=%+v", row, row.Error)
	}
	if got := chat.sessions[0].closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
	if rt := service.runtimeFor(row.ID); rt != nil {
		t.Fatalf("runtime still registered after failed launch: %+v", rt)
	}
}

// When storeMarkLive loses the transition because the row already failed, the
// stored row error is returned and the row keeps it untouched.
func TestChatLaunchStoredErrorSurvivesMarkLiveFailure(t *testing.T) {
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	chat.sessions[0].crash()
	failed := waitSessionFailed(t, store, sessionID)
	if failed.Error == nil || failed.Error.Message != "the bridge session ended unexpectedly" {
		t.Fatalf("failed row = %+v error=%+v", failed, failed.Error)
	}
	stored := *failed.Error
	before := len(chat.sessions)

	_, err = service.launchChat(context.Background(), failed, target.Path,
		harness.Definition{}, harness.Detection{}, provider.Config{}, nil,
		"", ChatPermissionFullAccess, "", "", false, 0, 0)
	var launchErr *LaunchError
	if !errors.As(err, &launchErr) {
		t.Fatalf("launch error = %v, want *LaunchError", err)
	}
	if launchErr.Err == nil || launchErr.Err.Error() != stored.Message {
		t.Fatalf("launch cause = %v, want stored %q", launchErr.Err, stored.Message)
	}
	if strings.Contains(err.Error(), "lost live transition") {
		t.Fatalf("fabricated transition error leaked: %v", err)
	}
	after, getErr := store.Sessions().Get(context.Background(), sessionID)
	if getErr != nil {
		t.Fatal(getErr)
	}
	if after.State != hostdata.SessionStateFailed || after.Error == nil ||
		after.Error.Code != stored.Code || after.Error.Message != stored.Message {
		t.Fatalf("row error changed: before=%+v after=%+v", stored, after.Error)
	}
	if len(chat.sessions) != before+1 {
		t.Fatalf("chat sessions = %d, want %d", len(chat.sessions), before+1)
	}
	if got := chat.sessions[len(chat.sessions)-1].closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
	if rt := service.runtimeFor(sessionID); rt != nil {
		t.Fatalf("runtime still registered after failed launch: %+v", rt)
	}
}

// A normal launch ends live with the watcher running; when that stream then
// ends, the watcher fallback records the real reason, closes the chat once and
// clears the runtime and owner binding (no state split).
func TestChatWatcherFallbackAfterLiveClosesChat(t *testing.T) {
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if result.Session.State != StateLive {
		t.Fatalf("launch state = %s, want live", result.Session.State)
	}
	if rt := service.runtimeFor(sessionID); rt == nil || rt.incarnationID != result.Session.IncarnationID {
		t.Fatalf("runtime after launch = %+v", rt)
	}
	if owner, err := store.SessionOwner().Get(context.Background(), sessionID); err != nil ||
		owner.IncarnationID != result.Session.IncarnationID {
		t.Fatalf("owner runtime after launch = %+v, %v", owner, err)
	}
	// The watcher is running: a normal turn is recorded.
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, sessionID, turnID, "completed")

	// The stream ends without a session.exited event.
	fake.crash()
	row := waitSessionFailed(t, store, sessionID)
	waitFor(t, "fallback closes the chat and clears the runtime", func() bool {
		return fake.closeCount() == 1 && service.runtimeFor(sessionID) == nil
	})
	if row.Error == nil || row.Error.Code != "bridge_exited" ||
		row.Error.Message != "the bridge session ended unexpectedly" {
		t.Fatalf("failed row = %+v error=%+v", row, row.Error)
	}
	if got := fake.closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
	if rt := service.runtimeFor(sessionID); rt != nil {
		t.Fatalf("runtime still registered after fallback: %+v", rt)
	}
	if owner, err := store.SessionOwner().Get(context.Background(), sessionID); err == nil {
		t.Fatalf("owner runtime row survived fallback: %+v", owner)
	}
}

func waitFor(t *testing.T, what string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if condition() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for: %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A stream reported closed at attach (sessiond proxy: attach.Closed or a
// close latch) is treated as a failed launch and still drains its replay for
// the real failure reason, even before the events channel closes.
func TestChatLaunchReportedClosedStreamDrainsRealReason(t *testing.T) {
	const wantReason = "bridge exited during resume"
	chat := newFakeChatRuntime()
	chat.prepare = func(s *fakeChatSession) {
		s.mu.Lock()
		s.streamClosed = true
		s.mu.Unlock()
		s.emit(ChatEvent{Type: "session.exited", Seq: 1,
			Data: json.RawMessage(`{"reason":"bridge exited during resume"}`)})
		go func() {
			time.Sleep(10 * time.Millisecond)
			s.crash()
		}()
	}
	service, store, target := newChatTestEnv(t, chat)
	_, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	var launchErr *LaunchError
	if !errors.As(err, &launchErr) {
		t.Fatalf("create error = %v, want *LaunchError", err)
	}
	if launchErr.Err == nil || launchErr.Err.Error() != wantReason {
		t.Fatalf("launch cause = %v, want %q", launchErr.Err, wantReason)
	}
	row := singleSessionRow(t, store)
	if row.State != hostdata.SessionStateFailed || row.Error == nil ||
		row.Error.Code != "bridge_exited" || row.Error.Message != wantReason {
		t.Fatalf("row = %+v error=%+v", row, row.Error)
	}
	if got := chat.sessions[0].closeCount(); got != 1 {
		t.Fatalf("chat.Close calls = %d, want 1", got)
	}
	if rt := service.runtimeFor(row.ID); rt != nil {
		t.Fatalf("runtime still registered after failed launch: %+v", rt)
	}
}

// Events already buffered on the proxy at launch are handled before the live
// transition settles and are not lost.
func TestChatLaunchBufferedStartupEventsAreDelivered(t *testing.T) {
	chat := newFakeChatRuntime()
	chat.prepare = func(s *fakeChatSession) {
		s.emit(ChatEvent{Type: "message.completed", Seq: 1,
			Data: json.RawMessage(`{"messageId":"msg-startup","text":"BUFFERED"}`)})
	}
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Session.State != StateLive {
		t.Fatalf("launch state = %s, want live", result.Session.State)
	}
	page, err := service.ChatHistory(context.Background(), result.Session.ID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range page.Items {
		if item.ItemKey == "message:msg-startup" && strings.Contains(item.Payload, "BUFFERED") {
			found = true
		}
	}
	if !found {
		t.Fatalf("buffered startup event was lost: %+v", page.Items)
	}
	if got := chat.sessions[0].closeCount(); got != 0 {
		t.Fatalf("chat.Close calls = %d, want 0", got)
	}
}

// A terminal that exits before the live transition reports the real exit
// reason instead of a fabricated transition error.
func TestTerminalLaunchAlreadyExitedReturnsRealExitError(t *testing.T) {
	env := newClaudeEnv(t, &fakeSpawner{})
	env.service.pty = ptyx.NewManager(ptyx.ManagerOptions{
		Spawner: ptyx.SpawnerFunc(func(ptyx.Config) (ptyx.Process, error) {
			proc := newFakeProcess()
			proc.exit(7)
			return proc, nil
		}),
	})
	_, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
	})
	var launchErr *LaunchError
	if !errors.As(err, &launchErr) {
		t.Fatalf("create error = %v, want *LaunchError", err)
	}
	if launchErr.Stage != stageSpawn {
		t.Fatalf("launch stage = %q, want %q", launchErr.Stage, stageSpawn)
	}
	const wantReason = "process exited with code 7"
	if launchErr.Err == nil || launchErr.Err.Error() != wantReason {
		t.Fatalf("launch cause = %v, want %q", launchErr.Err, wantReason)
	}
	if strings.Contains(err.Error(), "lost live transition") {
		t.Fatalf("fabricated transition error leaked: %v", err)
	}
	row := singleSessionRow(t, env.store)
	if row.State != hostdata.SessionStateFailed || row.Error == nil ||
		row.Error.Code != "exit_nonzero" || row.Error.Message != wantReason {
		t.Fatalf("row = %+v error=%+v", row, row.Error)
	}
	if row.ExitCode == nil || *row.ExitCode != 7 || row.ExitRequested {
		t.Fatalf("row exit = code %v requested %v, want natural code 7", row.ExitCode, row.ExitRequested)
	}
	if rt := env.service.runtimeFor(row.ID); rt != nil {
		t.Fatalf("runtime still registered after failed launch: %+v", rt)
	}
	if sessions := env.service.pty.List(); len(sessions) != 0 {
		t.Fatalf("terminal process still registered after failed launch: %+v", sessions)
	}
}

// A process that exits around the launch decision must either fail the launch
// with its real reason or go live and then be finalized by the exit watcher;
// neither path may report a fabricated transition error.
func TestTerminalLaunchExitAroundDecisionIsHonest(t *testing.T) {
	const wantReason = "process exited with code 7"
	for i := 0; i < 12; i++ {
		env := newClaudeEnv(t, &fakeSpawner{})
		delay := time.Duration(i%4) * 3 * time.Millisecond
		env.service.pty = ptyx.NewManager(ptyx.ManagerOptions{
			Spawner: ptyx.SpawnerFunc(func(ptyx.Config) (ptyx.Process, error) {
				proc := newFakeProcess()
				time.AfterFunc(delay, func() { proc.exit(7) })
				return proc, nil
			}),
		})
		result, err := env.service.Create(context.Background(), CreateRequest{
			WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
		})
		if err != nil {
			var launchErr *LaunchError
			if !errors.As(err, &launchErr) {
				t.Fatalf("round %d: create error = %v, want *LaunchError", i, err)
			}
			if launchErr.Err == nil || launchErr.Err.Error() != wantReason {
				t.Fatalf("round %d: launch cause = %v, want %q", i, launchErr.Err, wantReason)
			}
			if strings.Contains(err.Error(), "lost live transition") {
				t.Fatalf("round %d: fabricated transition error leaked: %v", i, err)
			}
			if rt := env.service.runtimeFor(launchErr.SessionID); rt != nil {
				t.Fatalf("round %d: runtime still registered after failed launch: %+v", i, rt)
			}
			row := singleSessionRow(t, env.store)
			if row.State != hostdata.SessionStateFailed || row.Error == nil ||
				row.Error.Code != "exit_nonzero" || row.Error.Message != wantReason {
				t.Fatalf("round %d: row = %+v error=%+v", i, row, row.Error)
			}
			continue
		}
		if result.Session.ID == "" {
			t.Fatalf("round %d: create returned no session id", i)
		}
		// The process exited after the live decision: the exit watcher must
		// finalize the row with the real status.
		row := waitSessionFailed(t, env.store, result.Session.ID)
		if row.Error == nil || row.Error.Code != "exit_nonzero" || row.Error.Message != wantReason {
			t.Fatalf("round %d: failed row = %+v error=%+v", i, row, row.Error)
		}
	}
}

// A terminal that exits after a healthy launch is finalized by the exit
// watcher with its real status, without a fabricated transition error.
func TestTerminalExitAfterLiveFinalizesThroughWatchExit(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.Session.State != StateLive {
		t.Fatalf("launch state = %s, want live", created.Session.State)
	}
	proc, _ := spawner.last()
	if proc == nil {
		t.Fatal("no fake process")
	}
	proc.exit(9)
	row := waitSessionFailed(t, env.store, created.Session.ID)
	const wantReason = "process exited with code 9"
	if row.Error == nil || row.Error.Code != "exit_nonzero" || row.Error.Message != wantReason {
		t.Fatalf("failed row = %+v error=%+v", row, row.Error)
	}
	if row.ExitCode == nil || *row.ExitCode != 9 || row.ExitRequested {
		t.Fatalf("row exit = code %v requested %v, want natural code 9", row.ExitCode, row.ExitRequested)
	}
	if strings.Contains(row.Error.Message, "lost live transition") {
		t.Fatalf("fabricated transition error leaked: %+v", row.Error)
	}
}
