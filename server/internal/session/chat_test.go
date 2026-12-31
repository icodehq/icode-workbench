package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

type fakeChatRuntime struct {
	adapters []ChatAdapterInfo
	sessions []*fakeChatSession
	opened   []ChatOpenRequest
	prepare  func(*fakeChatSession)
}

func newFakeChatRuntime() *fakeChatRuntime {
	return &fakeChatRuntime{adapters: []ChatAdapterInfo{{
		Harness: "claude",
		PermissionModes: []ChatPermissionMode{
			ChatPermissionAsk, ChatPermissionAcceptEdits, ChatPermissionAuto, ChatPermissionFullAccess,
		},
		PermissionModeControl: ChatPermissionAdapter,
		Steer:                 true,
		Images:                true,
		Commands:              true,
	}}}
}

func (f *fakeChatRuntime) Start(context.Context) error { return nil }
func (f *fakeChatRuntime) Adapters() []ChatAdapterInfo { return f.adapters }
func (f *fakeChatRuntime) Open(_ context.Context, req ChatOpenRequest) (ChatSession, error) {
	f.opened = append(f.opened, req)
	s := newFakeChatSession(req.SessionID, "handle-1")
	if f.prepare != nil {
		f.prepare(s)
	}
	f.sessions = append(f.sessions, s)
	return s, nil
}
func (f *fakeChatRuntime) Resume(_ context.Context, req ChatOpenRequest) (ChatSession, error) {
	f.opened = append(f.opened, req)
	s := newFakeChatSession(req.SessionID, req.ProviderHandle)
	if f.prepare != nil {
		f.prepare(s)
	}
	f.sessions = append(f.sessions, s)
	return s, nil
}
func (f *fakeChatRuntime) Close(context.Context) error {
	for _, s := range f.sessions {
		_ = s.Close(context.Background())
	}
	return nil
}

type fakeChatSession struct {
	sessionID string
	handle    string
	events    chan ChatEvent
	closed    chan struct{}

	mu           sync.Mutex
	eventsOnce   sync.Once
	closes       atomic.Int32
	streamClosed bool
	responses    []ChatResponse
	modes        []ChatPermissionMode
	cancelled    []string
	steered      []string
	stopped      []string
	stopErr      error
	prompts      []ChatTurn
	streaming    ChatStreaming
}

func newFakeChatSession(sessionID, handle string) *fakeChatSession {
	return &fakeChatSession{
		sessionID: sessionID, handle: handle,
		events: make(chan ChatEvent, 128), closed: make(chan struct{}),
	}
}

func (s *fakeChatSession) ProviderHandle() string { return s.handle }
func (s *fakeChatSession) Prompt(_ context.Context, turn ChatTurn) error {
	s.mu.Lock()
	s.prompts = append(s.prompts, turn)
	s.mu.Unlock()
	return nil
}
func (s *fakeChatSession) Steer(_ context.Context, _ string, text string) error {
	s.mu.Lock()
	s.steered = append(s.steered, text)
	s.mu.Unlock()
	return nil
}
func (s *fakeChatSession) Cancel(_ context.Context, turnID string) error {
	s.mu.Lock()
	s.cancelled = append(s.cancelled, turnID)
	s.mu.Unlock()
	return nil
}
func (s *fakeChatSession) Commands(context.Context) ([]ChatCommand, error) {
	return []ChatCommand{{Name: "fixture-command", Description: "Fixture command", Kind: "command"}}, nil
}

func (s *fakeChatSession) Respond(_ context.Context, response ChatResponse) error {
	s.mu.Lock()
	s.responses = append(s.responses, response)
	s.mu.Unlock()
	return nil
}
func (s *fakeChatSession) SetPermissionMode(_ context.Context, mode ChatPermissionMode) (PermissionModeResult, error) {
	s.mu.Lock()
	s.modes = append(s.modes, mode)
	s.mu.Unlock()
	return PermissionModeResult{Mode: mode, Applied: true}, nil
}
func (s *fakeChatSession) appliedModes() []ChatPermissionMode {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]ChatPermissionMode(nil), s.modes...)
}
func (s *fakeChatSession) answered() []ChatResponse {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]ChatResponse(nil), s.responses...)
}
func (s *fakeChatSession) steeredText() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.steered...)
}
func (s *fakeChatSession) cancelledTurns() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.cancelled...)
}
func (s *fakeChatSession) StopBackgroundTask(_ context.Context, taskID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopErr != nil {
		return s.stopErr
	}
	s.stopped = append(s.stopped, taskID)
	return nil
}
func (s *fakeChatSession) stoppedTasks() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.stopped...)
}
func (s *fakeChatSession) setStreaming(value ChatStreaming) {
	s.mu.Lock()
	s.streaming = value
	s.mu.Unlock()
}
func (s *fakeChatSession) Streaming() ChatStreaming {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.streaming
}
func (s *fakeChatSession) Close(context.Context) error {
	s.closes.Add(1)
	select {
	case <-s.closed:
	default:
		close(s.closed)
	}
	s.closeEvents()
	return nil
}
func (s *fakeChatSession) closeCount() int32 { return s.closes.Load() }
func (s *fakeChatSession) StreamClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.streamClosed
}
func (s *fakeChatSession) OwnerSlotInfo() (string, string, int, string) {
	return "slot_test", "1.0.0", 1, "rt_test"
}
func (s *fakeChatSession) crash() { s.closeEvents() }
func (s *fakeChatSession) closeEvents() {
	s.eventsOnce.Do(func() { close(s.events) })
}
func (s *fakeChatSession) Events() <-chan ChatEvent { return s.events }
func (s *fakeChatSession) emit(event ChatEvent) {
	select {
	case s.events <- event:
	case <-s.closed:
	}
}

func openChatStore(t *testing.T, dataDir string) *hostdata.Store {
	t.Helper()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func seedChatWorktree(t *testing.T, store *hostdata.Store) hostdata.WorktreeTarget {
	t.Helper()
	targetPath := t.TempDir()
	repo := hostdata.Repository{
		ID: "repo_chat", Path: targetPath, PathKey: hostdata.PathKey(targetPath),
		Name: "chat", DefaultBranch: "main", CreatedAt: testNow, UpdatedAt: testNow,
	}
	primary := hostdata.Worktree{
		ID: "wt_chat", RepoID: repo.ID, Kind: hostdata.WorktreeKindPrimary,
		Path: targetPath, PathKey: hostdata.PathKey(targetPath), Branch: "main",
		BaseRef: "main", BaseOID: "0123456789abcdef0123456789abcdef01234567",
		State: hostdata.WorktreeStateReady, CreatedAt: testNow, UpdatedAt: testNow,
	}
	if err := store.WithTx(context.Background(), func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(context.Background(), repo, primary)
	}); err != nil {
		t.Fatal(err)
	}
	return hostdata.WorktreeTarget{ID: primary.ID, Path: targetPath}
}

func newChatTestService(t *testing.T, dataDir string, store *hostdata.Store, target hostdata.WorktreeTarget, chat *fakeChatRuntime) *Service {
	t.Helper()
	return newChatTestServiceWith(t, dataDir, store, target, chat, nil)
}

func newChatTestServiceWith(
	t *testing.T,
	dataDir string,
	store *hostdata.Store,
	target hostdata.WorktreeTarget,
	chat *fakeChatRuntime,
	configure func(*Options),
) *Service {
	t.Helper()
	opts := Options{
		DataDir: dataDir, Store: store,
		Worktrees: fakeWorktreeResolver{target: target},
		HarnessDetector: fakeDetector{detection: harness.Detection{
			ID: "claude", Status: harness.Available, Argv: []string{"fake-agent"},
		}},
		Chat: chat,
		Now:  func() time.Time { return testNow },
	}
	if configure != nil {
		configure(&opts)
	}
	service, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	return service
}

type countingProviderFiles struct {
	closes *atomic.Int32
}

func (c countingProviderFiles) Materialize(context.Context, provider.Config, *provider.Plan, string) (provider.Materialization, error) {
	return provider.Materialization{
		Spec: provider.LaunchSpec{Args: []string{"--fake-provider"}},
		Close: func() error {
			c.closes.Add(1)
			return nil
		},
	}, nil
}

func newChatTestEnv(t *testing.T, chat *fakeChatRuntime) (*Service, *hostdata.Store, hostdata.WorktreeTarget) {
	t.Helper()
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	service := newChatTestService(t, dataDir, store, target, chat)
	return service, store, target
}

func waitForChatItem(t *testing.T, service *Service, sessionID string) ChatHistoryPage {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil && len(page.Items) > 0 {
			return page
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("chat item not persisted")
	return ChatHistoryPage{}
}

func waitChatRequest(t *testing.T, service *Service, sessionID, requestID, state string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil {
			for _, request := range page.Requests {
				if request.RequestID == requestID && request.State == state {
					return
				}
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("request %s did not reach %s", requestID, state)
}

func waitChatTurn(t *testing.T, service *Service, sessionID, turnID, state string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil {
			for _, turn := range page.Turns {
				if turn.TurnID == turnID && turn.State == state {
					return
				}
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("turn %s did not reach %s", turnID, state)
}

func waitChatItems(t *testing.T, service *Service, sessionID string, count int) ChatHistoryPage {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil && len(page.Items) >= count {
			return page
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("chat items did not reach %d", count)
	return ChatHistoryPage{}
}

func waitChatAttention(t *testing.T, service *Service, sessionID string, kind activity.AttentionKind) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		snapshot, err := service.Get(context.Background(), sessionID)
		if err == nil && snapshot.Activity.State == activity.StateWaiting &&
			snapshot.Activity.AttentionKind != nil && *snapshot.Activity.AttentionKind == kind {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("attention %s was not raised", kind)
}

func waitChatActivity(t *testing.T, service *Service, sessionID string, state activity.State, outcome activity.Outcome) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		snapshot, err := service.Get(context.Background(), sessionID)
		if err == nil && snapshot.Activity.State == state &&
			snapshot.Activity.Outcome != nil && *snapshot.Activity.Outcome == outcome {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("activity did not reach %s/%s", state, outcome)
}

func TestChatCreatePromptAndHistory(t *testing.T) {
	chat := newFakeChatRuntime()
	service, store, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if result.Session.Kind != KindChat || result.Session.PermissionMode != ChatPermissionFullAccess {
		t.Fatalf("session = %+v", result.Session)
	}
	if chat.opened[0].Launch.Program != "fake-agent" {
		t.Fatalf("launch = %+v", chat.opened[0].Launch)
	}
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "message.completed", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"messageId":"msg-1","text":"OK"}`)})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})

	page := waitForChatItem(t, service, sessionID)
	// Events are journaled asynchronously; the item can land before the turn's
	// terminal state, so wait for both instead of racing the writer.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(page.Items) == 1 && page.Items[0].Kind == "message.completed" &&
			len(page.Turns) == 1 && page.Turns[0].State == "completed" {
			break
		}
		time.Sleep(5 * time.Millisecond)
		page, _ = service.ChatHistory(context.Background(), sessionID, 0, 50)
	}
	if len(page.Items) != 1 || page.Items[0].Kind != "message.completed" {
		t.Fatalf("items = %+v", page.Items)
	}
	if len(page.Turns) != 1 || page.Turns[0].State != "completed" {
		t.Fatalf("turns = %+v", page.Turns)
	}
	record, err := store.Sessions().Get(context.Background(), sessionID)
	if err != nil || record.Kind != KindChat {
		t.Fatalf("record = %+v, %v", record, err)
	}
}

func TestChatContextCompactionEvents(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "/compact")
	if err != nil {
		t.Fatal(err)
	}
	subscription, err := service.Subscribe(64)
	if err != nil {
		t.Fatal(err)
	}
	defer subscription.Close()
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "context.compacting", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"active":true}`)})
	fake.emit(ChatEvent{Type: "context.compacting", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"active":false}`)})
	fake.emit(ChatEvent{Type: "context.compacted", TurnID: turnID, Seq: 4,
		Data: json.RawMessage(`{"trigger":"manual","preTokens":180000,"postTokens":24000,"durationMs":4200}`)})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: turnID, Seq: 5,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})

	seen := map[string]int64{}
	timeout := time.After(2 * time.Second)
	waiting := true
	for waiting {
		select {
		case event := <-subscription.Events:
			if event.Kind != EventChat || event.Chat == nil {
				continue
			}
			if event.Chat.Type == "context.compacting" || event.Chat.Type == "context.compacted" {
				seen[event.Chat.Type] = event.Ordinal
			}
			if event.Chat.Type == "turn.completed" {
				waiting = false
			}
		case <-timeout:
			t.Fatalf("timed out waiting for chat events, seen = %v", seen)
		}
	}
	if ordinal, ok := seen["context.compacting"]; !ok || ordinal != 0 {
		t.Fatalf("context.compacting ordinal = %d, present = %v", ordinal, ok)
	}
	if ordinal, ok := seen["context.compacted"]; !ok || ordinal == 0 {
		t.Fatalf("context.compacted ordinal = %d, present = %v", ordinal, ok)
	}

	deadline := time.Now().Add(2 * time.Second)
	var page ChatHistoryPage
	for time.Now().Before(deadline) {
		page, err = service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil && len(page.Items) >= 1 && len(page.Turns) == 1 && page.Turns[0].State == "completed" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if len(page.Items) != 1 || page.Items[0].Kind != "context.compacted" {
		t.Fatalf("items = %+v", page.Items)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(page.Items[0].Payload), &payload); err != nil {
		t.Fatalf("payload = %q, %v", page.Items[0].Payload, err)
	}
	if payload["preTokens"] != float64(180000) || payload["postTokens"] != float64(24000) {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestChatPayloadCap(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if _, err := service.PromptChat(context.Background(), sessionID,
		strings.Repeat("x", maxChatPayloadBytes+1)); err == nil {
		t.Fatal("oversized prompt was accepted")
	}
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	big, err := json.Marshal(map[string]string{
		"messageId": "msg-big",
		"text":      strings.Repeat("x", maxChatPayloadBytes+1),
	})
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "message.completed", TurnID: turnID, Seq: 2, Data: big})
	page := waitForChatItem(t, service, sessionID)
	if len(page.Items) != 1 {
		t.Fatalf("items = %+v", page.Items)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(page.Items[0].Payload), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["truncated"] != true {
		t.Fatalf("payload was not truncated: %s", page.Items[0].Payload)
	}
	if original, _ := payload["originalBytes"].(float64); int(original) <= maxChatPayloadBytes {
		t.Fatalf("original bytes = %v", payload["originalBytes"])
	}
}

func TestChatFullAccessAutoAnswersPermission(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "permission.requested", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"requestId":"perm-1","title":"Allow?"}`)})
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if len(fake.answered()) > 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if responses := fake.answered(); len(responses) != 1 || responses[0].Decision != "allow" {
		t.Fatalf("responses = %+v", responses)
	}
}

func TestChatAskPermissionAndModeSwitch(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
		PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "permission.requested", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"requestId":"perm-1","title":"Allow?"}`)})
	waitChatRequest(t, service, sessionID, "perm-1", "pending")
	if responses := fake.answered(); len(responses) != 0 {
		t.Fatalf("ask mode auto-answered: %+v", responses)
	}
	waitChatAttention(t, service, sessionID, activity.AttentionPermission)
	if err := service.RespondChatPermission(context.Background(), sessionID, "perm-1", "allow"); err != nil {
		t.Fatal(err)
	}
	if responses := fake.answered(); len(responses) != 1 {
		t.Fatalf("responses = %+v", responses)
	}
	fake.emit(ChatEvent{Type: "permission.resolved", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"requestId":"perm-1","decision":"allow"}`)})
	waitChatRequest(t, service, sessionID, "perm-1", "answered")
	fake.emit(ChatEvent{Type: "permission.requested", TurnID: turnID, Seq: 4,
		Data: json.RawMessage(`{"requestId":"perm-2","title":"Allow again?"}`)})
	waitChatRequest(t, service, sessionID, "perm-2", "pending")

	if _, err := service.UpdateChatPermissionMode(context.Background(), sessionID, ChatPermissionFullAccess); err != nil {
		t.Fatal(err)
	}
	if modes := fake.appliedModes(); len(modes) != 1 || modes[0] != ChatPermissionFullAccess {
		t.Fatalf("modes = %+v", modes)
	}
	responses := fake.answered()
	if len(responses) != 2 || responses[1].RequestID != "perm-2" || responses[1].Decision != "allow" {
		t.Fatalf("pending requests were not allowed on full access: %+v", responses)
	}
}

func TestChatCancelTurn(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	if err := service.CancelChatTurn(context.Background(), sessionID, turnID); err != nil {
		t.Fatal(err)
	}
	if cancelled := chat.sessions[0].cancelledTurns(); len(cancelled) != 1 || cancelled[0] != turnID {
		t.Fatalf("cancelled = %+v", cancelled)
	}
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if err := service.CancelChatTurn(context.Background(), sessionID, turnID); !errors.Is(err, ErrChatTurnNotActive) {
		t.Fatalf("cancel after stop = %v", err)
	}
}

func TestChatQuestionAndFailedTurn(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "question.requested", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"requestId":"q-1","question":"Which?","options":["A","B"]}`)})
	waitChatRequest(t, service, sessionID, "q-1", "pending")
	if responses := fake.answered(); len(responses) != 0 {
		t.Fatalf("full access auto-answered a question: %+v", responses)
	}
	waitChatAttention(t, service, sessionID, activity.AttentionQuestion)
	if err := service.RespondChatQuestion(context.Background(), sessionID, "q-1", []string{"A"}); err != nil {
		t.Fatal(err)
	}
	if responses := fake.answered(); len(responses) != 1 ||
		len(responses[0].Answers) != 1 || responses[0].Answers[0] != "A" {
		t.Fatalf("responses = %+v", responses)
	}
	fake.emit(ChatEvent{Type: "question.resolved", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"requestId":"q-1"}`)})
	waitChatRequest(t, service, sessionID, "q-1", "answered")

	fake.emit(ChatEvent{Type: "turn.failed", TurnID: turnID, Seq: 4,
		Data: json.RawMessage(`{"reason":"boom"}`)})
	waitChatTurn(t, service, sessionID, turnID, "failed")
	page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Turns) != 1 || page.Turns[0].ErrorCode != "turn_failed" ||
		page.Turns[0].ErrorMessage != "boom" {
		t.Fatalf("turns = %+v", page.Turns)
	}
	waitChatActivity(t, service, sessionID, activity.StateIdle, activity.OutcomeFailed)
}

func TestChatPermissionModeValidation(t *testing.T) {
	chat := newFakeChatRuntime()
	chat.adapters = []ChatAdapterInfo{
		{Harness: "claude", PermissionModes: []ChatPermissionMode{
			ChatPermissionAsk, ChatPermissionAcceptEdits, ChatPermissionAuto, ChatPermissionFullAccess,
		}, PermissionModeControl: ChatPermissionAdapter},
		{Harness: "codex", PermissionModes: []ChatPermissionMode{
			ChatPermissionAsk, ChatPermissionAuto, ChatPermissionFullAccess,
		}, PermissionModeControl: ChatPermissionAdapter},
		{Harness: "opencode", PermissionModes: []ChatPermissionMode{
			ChatPermissionAsk, ChatPermissionFullAccess,
		}, PermissionModeControl: ChatPermissionHost},
		{Harness: "pi", PermissionModeControl: ChatPermissionNone},
	}
	service, _, target := newChatTestEnv(t, chat)
	create := func(harnessID string, mode ChatPermissionMode) (Snapshot, error) {
		t.Helper()
		result, err := service.Create(context.Background(), CreateRequest{
			WorktreeID: target.ID, Harness: harnessID, Kind: KindChat,
			PermissionMode: mode,
		})
		return result.Session, err
	}
	for _, tc := range []struct {
		harness string
		mode    ChatPermissionMode
	}{
		{"codex", ChatPermissionAcceptEdits},
		{"opencode", ChatPermissionAuto},
		{"pi", ChatPermissionAsk},
	} {
		if _, err := create(tc.harness, tc.mode); !errors.Is(err, ErrUnsupportedPermissionMode) {
			t.Fatalf("%s/%s create = %v", tc.harness, tc.mode, err)
		}
	}
	pi, err := create("pi", ChatPermissionFullAccess)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpdateChatPermissionMode(context.Background(), pi.ID, ChatPermissionFullAccess); !errors.Is(err, ErrUnsupportedPermissionMode) {
		t.Fatalf("pi mode change = %v", err)
	}
	codex, err := create("codex", ChatPermissionAsk)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpdateChatPermissionMode(context.Background(), codex.ID, ChatPermissionAcceptEdits); !errors.Is(err, ErrUnsupportedPermissionMode) {
		t.Fatalf("codex accept-edits = %v", err)
	}
	opencode, err := create("opencode", ChatPermissionAsk)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpdateChatPermissionMode(context.Background(), opencode.ID, ChatPermissionAuto); !errors.Is(err, ErrUnsupportedPermissionMode) {
		t.Fatalf("opencode auto = %v", err)
	}
	if mode, err := service.UpdateChatPermissionMode(context.Background(), opencode.ID, ChatPermissionFullAccess); err != nil || mode != ChatPermissionFullAccess {
		t.Fatalf("opencode full = %q, %v", mode, err)
	}
	claude, err := create("claude", ChatPermissionAsk)
	if err != nil {
		t.Fatal(err)
	}
	if mode, err := service.UpdateChatPermissionMode(context.Background(), claude.ID, ChatPermissionAcceptEdits); err != nil || mode != ChatPermissionAcceptEdits {
		t.Fatalf("claude accept-edits = %q, %v", mode, err)
	}
	for _, mode := range []ChatPermissionMode{ChatPermissionAuto, ChatPermissionAsk} {
		if got, err := service.UpdateChatPermissionMode(context.Background(), claude.ID, mode); err != nil || got != mode {
			t.Fatalf("claude %s = %q, %v", mode, got, err)
		}
	}
}

func TestChatHistoryPaginationAndStreaming(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	for index, messageID := range []string{"m1", "m2", "m3"} {
		data, err := json.Marshal(map[string]string{"messageId": messageID, "text": messageID})
		if err != nil {
			t.Fatal(err)
		}
		fake.emit(ChatEvent{Type: "message.completed", TurnID: turnID,
			Seq: uint64(index + 2), Data: data})
	}
	if page := waitChatItems(t, service, sessionID, 3); len(page.Items) != 3 {
		t.Fatalf("items = %+v", page.Items)
	}
	newest, err := service.ChatHistory(context.Background(), sessionID, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(newest.Items) != 2 || !newest.HasMore {
		t.Fatalf("newest page = %+v", newest)
	}
	older, err := service.ChatHistory(context.Background(), sessionID, newest.Items[0].Ordinal, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(older.Items) != 1 || older.HasMore {
		t.Fatalf("older page = %+v", older)
	}
	var payload map[string]string
	if err := json.Unmarshal([]byte(older.Items[0].Payload), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["messageId"] != "m1" {
		t.Fatalf("older item = %+v", payload)
	}

	fake.setStreaming(ChatStreaming{TurnID: turnID, Text: "partial"})
	live, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if live.Streaming == nil || live.Streaming.TurnID != turnID || live.Streaming.Text != "partial" {
		t.Fatalf("streaming = %+v", live.Streaming)
	}
}

func TestChatStopExpiresPendingRequests(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
		PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "permission.requested", TurnID: turnID, Seq: 1,
		Data: json.RawMessage(`{"requestId":"perm-stop","title":"Allow?"}`)})
	waitChatRequest(t, service, sessionID, "perm-stop", "pending")
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	waitChatRequest(t, service, sessionID, "perm-stop", "expired")
}

func TestChatBridgeExitFailsSession(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if _, err := service.PromptChat(context.Background(), sessionID, "hello"); err != nil {
		t.Fatal(err)
	}
	chat.sessions[0].crash()
	deadline := time.Now().Add(2 * time.Second)
	for {
		snapshot, err := service.Get(context.Background(), sessionID)
		if err == nil && snapshot.State == StateFailed &&
			snapshot.Error != nil && snapshot.Error.Code == "bridge_exited" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("session did not fail after bridge exit: %+v, %v", snapshot, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	waitChatActivity(t, service, sessionID, activity.StateIdle, activity.OutcomeFailed)
}

func TestChatProviderCleanup(t *testing.T) {
	var closes atomic.Int32
	chat := newFakeChatRuntime()
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	service := newChatTestServiceWith(t, dataDir, store, target, chat, func(opts *Options) {
		opts.ProviderResolver = fakeResolver{cfg: provider.Config{
			ID: "prv_chat", Harness: provider.Claude, Name: "chat",
			BaseURL: "https://example.invalid", Model: "mock",
			APIKey: provider.NewSecret("sk-chat-secret"),
		}}
		opts.ProviderFiles = countingProviderFiles{closes: &closes}
	})
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat, ProviderID: "prv_chat",
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if closes.Load() != 1 {
		t.Fatalf("provider close calls after stop = %d", closes.Load())
	}
	if _, err := service.Remove(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if closes.Load() != 1 {
		t.Fatalf("provider close calls after remove = %d", closes.Load())
	}
}

func TestChatRestartClearsJournal(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "message.completed", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"messageId":"msg-1","text":"OK"}`)})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	if page := waitForChatItem(t, service, sessionID); len(page.Items) != 1 {
		t.Fatalf("items before restart = %+v", page.Items)
	}

	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Restart(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if len(chat.opened) != 2 || chat.opened[1].ProviderHandle != "" {
		t.Fatalf("restart opens = %+v", chat.opened)
	}
	page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 0 || len(page.Turns) != 0 {
		t.Fatalf("journal after restart = %+v / %+v", page.Items, page.Turns)
	}
}

func TestChatRecoveryAfterHostRestart(t *testing.T) {
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	chat := newFakeChatRuntime()
	service := newChatTestService(t, dataDir, store, target, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
		PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{Type: "permission.requested", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"requestId":"perm-1","title":"Allow?"}`)})
	fake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"id":"task_shell","taskId":"task_shell","kind":"command","label":"dev","state":"working","startedAt":1700000000000,"backgrounded":true}`),
	})
	fake.emit(ChatEvent{
		Type: "subagent.updated", TurnID: turnID, Seq: 4,
		Data: json.RawMessage(`{"id":"agent_1","groupId":"` + turnID + `","label":"Audit","state":"working","startedAt":1700000000000}`),
	})
	deadline := time.Now().Add(2 * time.Second)
	for {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil && len(page.Requests) == 1 && len(page.Items) == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("pending request or work items were not persisted")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}

	recoveredChat := newFakeChatRuntime()
	recovered := newChatTestService(t, dataDir, store, target, recoveredChat)
	snapshot, err := recovered.Get(context.Background(), sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.State != StateUnavailable || snapshot.Error == nil || snapshot.Error.Code != "host_restarted" {
		t.Fatalf("recovered snapshot = %+v", snapshot)
	}
	page, err := recovered.ChatHistory(context.Background(), sessionID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Turns) != 1 || page.Turns[0].State != "failed" || page.Turns[0].ErrorCode != "host_restarted" {
		t.Fatalf("recovered turns = %+v", page.Turns)
	}
	if len(page.Requests) != 1 || page.Requests[0].State != "expired" {
		t.Fatalf("recovered requests = %+v", page.Requests)
	}
	for _, item := range page.Items {
		expected := "unverifiable"
		if chatPayloadState(item) != expected || !strings.Contains(item.Payload, `"settledAt"`) {
			t.Fatalf("recovered work item was not settled: %+v", item)
		}
	}

	if _, err := recovered.Resume(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if len(recoveredChat.opened) != 1 || recoveredChat.opened[0].ProviderHandle != "handle-1" {
		t.Fatalf("resume opens = %+v", recoveredChat.opened)
	}
}

func TestChatStopResumeAndRemove(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	stopped, err := service.Get(context.Background(), sessionID)
	if err != nil || stopped.State != StateExited || !stopped.ExitRequested {
		t.Fatalf("stopped = %+v, %v", stopped, err)
	}
	if _, err := service.Resume(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if len(chat.opened) != 2 || chat.opened[1].ProviderHandle != "handle-1" {
		t.Fatalf("resume opens = %+v", chat.opened)
	}
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Remove(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
}

func TestChatQueueDispatchesAfterTurn(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.QueueChat(context.Background(), sessionID, "second", "desk"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.QueueChat(context.Background(), sessionID, "third", "web"); err != nil {
		t.Fatal(err)
	}
	queue, err := service.QueuedChat(context.Background(), sessionID)
	if err != nil || len(queue) != 2 || queue[0].Text != "second" {
		t.Fatalf("queue = %+v, %v", queue, err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: first, Seq: 2,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, sessionID, first, "completed")
	deadline := time.Now().Add(2 * time.Second)
	for {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		dispatched := false
		for _, turn := range page.Turns {
			if turn.Prompt == "second" {
				dispatched = true
			}
		}
		if err == nil && len(page.Turns) == 2 && dispatched {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("queued turn was not dispatched: %+v, %v", page.Turns, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	queue, err = service.QueuedChat(context.Background(), sessionID)
	if err != nil || len(queue) != 1 || queue[0].Text != "third" {
		t.Fatalf("remaining queue = %+v, %v", queue, err)
	}
}

func TestChatQueuedPromptWaitsWhenIdle(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	queueID, err := service.QueueChat(context.Background(), sessionID, "held while idle", "desk")
	if err != nil {
		t.Fatal(err)
	}
	waitChatQueueState(t, service, sessionID, 1, "")
	page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, turn := range page.Turns {
		if turn.Prompt == "held while idle" {
			t.Fatalf("queued prompt started without a send: %+v", turn)
		}
	}
	if _, err := service.SendQueuedChat(context.Background(), sessionID, queueID); err != nil {
		t.Fatal(err)
	}
	waitChatQueueState(t, service, sessionID, 0, "")
	waitChatPromptTurn(t, service, sessionID, "held while idle")
}

func waitChatQueueState(t *testing.T, service *Service, sessionID string, items int, pause string) ChatQueueState {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	var state ChatQueueState
	var err error
	for time.Now().Before(deadline) {
		state, err = service.ChatQueueState(context.Background(), sessionID)
		if err == nil && len(state.Items) == items && state.PauseReason == pause {
			return state
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("queue state = %+v, %v; want items=%d pause=%q", state, err, items, pause)
	return state
}

func waitChatPromptTurn(t *testing.T, service *Service, sessionID, prompt string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil {
			for _, turn := range page.Turns {
				if turn.Prompt == prompt {
					return
				}
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("turn with prompt %q was not dispatched", prompt)
}

func TestChatSendPromptQueuesWhileActive(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	outcome, err := service.SendChatPrompt(context.Background(), sessionID, "second", nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Queued || outcome.QueueID == "" || outcome.TurnID != "" {
		t.Fatalf("outcome = %+v", outcome)
	}
	waitChatQueueState(t, service, sessionID, 1, "")
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: first, Seq: 2,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, sessionID, first, "completed")
	waitChatPromptTurn(t, service, sessionID, "second")
	waitChatQueueState(t, service, sessionID, 0, "")
}

func TestChatSendPromptStartsWhenIdle(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	outcome, err := service.SendChatPrompt(context.Background(), sessionID, "hello", nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Queued || outcome.TurnID == "" {
		t.Fatalf("outcome = %+v", outcome)
	}
	waitChatQueueState(t, service, sessionID, 0, "")
	waitChatTurn(t, service, sessionID, outcome.TurnID, "pending")
}

func TestChatSendPromptRejectsWhileActiveWithoutQueueing(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if _, err := service.PromptChat(context.Background(), sessionID, "first"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.SendChatPrompt(context.Background(), sessionID, "second", nil, false); !errors.Is(err, ErrChatTurnActive) {
		t.Fatalf("direct send while active = %v", err)
	}
}

func TestChatQueuePausesOnStopAndResumes(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	if _, err := service.QueueChat(context.Background(), sessionID, "queued", "desk"); err != nil {
		t.Fatal(err)
	}
	fake.emit(ChatEvent{Type: "turn.cancelled", TurnID: first, Seq: 2})
	waitChatTurn(t, service, sessionID, first, "cancelled")
	waitChatQueueState(t, service, sessionID, 1, "stopped")
	started, err := service.ResumeQueuedChat(context.Background(), sessionID)
	if err != nil || !started {
		t.Fatalf("resume = %v, %v", started, err)
	}
	waitChatQueueState(t, service, sessionID, 0, "")
	waitChatPromptTurn(t, service, sessionID, "queued")
}

func TestChatQueuePausesOnFailure(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	if _, err := service.QueueChat(context.Background(), sessionID, "queued", "desk"); err != nil {
		t.Fatal(err)
	}
	fake.emit(ChatEvent{Type: "turn.failed", TurnID: first, Seq: 2,
		Data: json.RawMessage(`{"reason":"provider failed"}`)})
	waitChatTurn(t, service, sessionID, first, "failed")
	waitChatQueueState(t, service, sessionID, 1, "failed")
	if _, err := service.ResumeQueuedChat(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	waitChatPromptTurn(t, service, sessionID, "queued")
}

func TestChatSendQueuedStartsNowAndLiftsPause(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	queueID, err := service.QueueChat(context.Background(), sessionID, "send me now", "desk")
	if err != nil {
		t.Fatal(err)
	}
	fake.emit(ChatEvent{Type: "turn.cancelled", TurnID: first, Seq: 2})
	waitChatQueueState(t, service, sessionID, 1, "stopped")
	turnID, err := service.SendQueuedChat(context.Background(), sessionID, queueID)
	if err != nil || turnID == "" {
		t.Fatalf("send queued = %q, %v", turnID, err)
	}
	waitChatQueueState(t, service, sessionID, 0, "")
	waitChatTurn(t, service, sessionID, turnID, "pending")
}

func TestChatQueueStaysPausedAfterRestart(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	if _, err := service.QueueChat(context.Background(), sessionID, "after restart", "desk"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Resume(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	waitChatQueueState(t, service, sessionID, 1, "restarted")
	if _, err := service.ResumeQueuedChat(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	waitChatPromptTurn(t, service, sessionID, "after restart")
}

func TestChatQueueEditDeleteAndSteer(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	queueID, err := service.QueueChat(context.Background(), sessionID, "queued", "desk")
	if err != nil {
		t.Fatal(err)
	}
	if err := service.UpdateQueuedChat(context.Background(), sessionID, queueID, "edited"); err != nil {
		t.Fatal(err)
	}
	queue, _ := service.QueuedChat(context.Background(), sessionID)
	if len(queue) != 1 || queue[0].Text != "edited" {
		t.Fatalf("queue = %+v", queue)
	}
	if err := service.SteerQueuedChat(context.Background(), sessionID, queueID); err != nil {
		t.Fatal(err)
	}
	if steered := fake.steeredText(); len(steered) != 1 || steered[0] != "edited" {
		t.Fatalf("steered = %+v", steered)
	}
	queue, _ = service.QueuedChat(context.Background(), sessionID)
	if len(queue) != 0 {
		t.Fatalf("queue after steer = %+v", queue)
	}
	secondID, err := service.QueueChat(context.Background(), sessionID, "delete me", "web")
	if err != nil {
		t.Fatal(err)
	}
	if err := service.DeleteQueuedChat(context.Background(), sessionID, secondID); err != nil {
		t.Fatal(err)
	}
	if err := service.DeleteQueuedChat(context.Background(), sessionID, secondID); !errors.Is(err, ErrChatQueueNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}

func TestChatSteerActiveTurn(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	if err := service.SteerChat(context.Background(), sessionID, "more context"); err != nil {
		t.Fatal(err)
	}
	if steered := fake.steeredText(); len(steered) != 1 || steered[0] != "more context" {
		t.Fatalf("steered = %+v", steered)
	}
}

func TestChatReasoningDurationRecorded(t *testing.T) {
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	target := seedChatWorktree(t, store)
	chat := newFakeChatRuntime()
	now := testNow
	service := newChatTestServiceWith(t, dataDir, store, target, chat, func(opts *Options) {
		opts.Now = func() time.Time { return now }
	})
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "think")
	if err != nil {
		t.Fatal(err)
	}
	if len(chat.sessions) != 1 {
		t.Fatalf("sessions = %d", len(chat.sessions))
	}
	chatSession := chat.sessions[0]
	service.handleChatEvent(sessionID, result.Session.IncarnationID, chatSession, ChatEvent{
		Type: "reasoning.delta", TurnID: turnID, Data: json.RawMessage(`{"text":"thinking"}`),
	})
	now = now.Add(2400 * time.Millisecond)
	service.handleChatEvent(sessionID, result.Session.IncarnationID, chatSession, ChatEvent{
		Type: "reasoning.completed", TurnID: turnID,
		Data: json.RawMessage(`{"reasoningId":"reasoning:1","text":"thinking"}`),
	})
	page, err := service.ChatHistory(context.Background(), sessionID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	var item *hostdata.ChatItem
	for index := range page.Items {
		if page.Items[index].Kind == "reasoning.completed" {
			item = &page.Items[index]
			break
		}
	}
	if item == nil {
		t.Fatalf("items = %+v", page.Items)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(item.Payload), &payload); err != nil {
		t.Fatal(err)
	}
	if duration, ok := payload["durationMs"].(float64); !ok || duration != 2400 {
		t.Fatalf("reasoning payload = %s", item.Payload)
	}
}

func TestChatAttachmentsStageSendAndDelete(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	attachment, err := service.UploadChatAttachment(context.Background(), sessionID,
		"../shot.png", "image/png; charset=binary", []byte("png-data"))
	if err != nil {
		t.Fatal(err)
	}
	if attachment.Name != "shot.png" || attachment.Mime != "image/png" || attachment.Size != 8 {
		t.Fatalf("attachment = %+v", attachment)
	}
	if _, err := os.Stat(attachment.Path); err != nil {
		t.Fatalf("staged file: %v", err)
	}
	staged, err := service.ChatAttachments(context.Background(), sessionID)
	if err != nil || len(staged) != 1 || staged[0].AttachmentID != attachment.AttachmentID {
		t.Fatalf("staged = %+v, %v", staged, err)
	}
	read, data, err := service.ReadChatAttachment(context.Background(), sessionID, attachment.AttachmentID)
	if err != nil || read.AttachmentID != attachment.AttachmentID || string(data) != "png-data" {
		t.Fatalf("read attachment = %+v, %q, %v", read, data, err)
	}
	if _, _, err := service.ReadChatAttachment(context.Background(), sessionID, "att_missing"); !errors.Is(err, ErrChatAttachmentNotFound) {
		t.Fatalf("read missing = %v", err)
	}
	if _, err := service.PromptChatWithAttachments(context.Background(), sessionID,
		"look", []string{attachment.AttachmentID}); err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.mu.Lock()
	prompts := append([]ChatTurn(nil), fake.prompts...)
	fake.mu.Unlock()
	if len(prompts) != 1 || len(prompts[0].Attachments) != 1 || prompts[0].Attachments[0] != attachment.Path {
		t.Fatalf("prompts = %+v", prompts)
	}
	history, err := service.ChatHistory(context.Background(), sessionID, 0, 10)
	if err != nil || len(history.Turns) != 1 {
		t.Fatalf("history = %+v, %v", history, err)
	}
	var refs []hostdata.ChatTurnAttachment
	if err := json.Unmarshal([]byte(history.Turns[0].AttachmentsJSON), &refs); err != nil {
		t.Fatalf("turn attachments json = %q: %v", history.Turns[0].AttachmentsJSON, err)
	}
	if len(refs) != 1 || refs[0].AttachmentID != attachment.AttachmentID ||
		refs[0].Name != "shot.png" || refs[0].Mime != "image/png" || refs[0].Size != 8 {
		t.Fatalf("turn attachments = %+v", refs)
	}
	if staged, err = service.ChatAttachments(context.Background(), sessionID); err != nil || len(staged) != 0 {
		t.Fatalf("staged after send = %+v, %v", staged, err)
	}
	if err := service.DeleteChatAttachment(context.Background(), sessionID, attachment.AttachmentID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(attachment.Path); !os.IsNotExist(err) {
		t.Fatalf("attachment file still exists: %v", err)
	}
	if err := service.DeleteChatAttachment(context.Background(), sessionID, attachment.AttachmentID); !errors.Is(err, ErrChatAttachmentNotFound) {
		t.Fatalf("delete missing = %v", err)
	}
	if _, _, err := service.ReadChatAttachment(context.Background(), sessionID, attachment.AttachmentID); !errors.Is(err, ErrChatAttachmentNotFound) {
		t.Fatalf("read deleted = %v", err)
	}
}

func TestChatAttachmentsRejectUnsupportedAndInvalid(t *testing.T) {
	chat := newFakeChatRuntime()
	chat.adapters[0].Images = false
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UploadChatAttachment(context.Background(), result.Session.ID,
		"shot.png", "image/png", []byte("png")); !errors.Is(err, ErrChatAttachmentUnsupported) {
		t.Fatalf("unsupported = %v", err)
	}
	chat.adapters[0].Images = true
	if _, err := service.UploadChatAttachment(context.Background(), result.Session.ID,
		"notes.txt", "text/plain", []byte("text")); !errors.Is(err, ErrChatAttachmentInvalid) {
		t.Fatalf("invalid mime = %v", err)
	}
	if _, err := service.UploadChatAttachment(context.Background(), result.Session.ID,
		"big.png", "image/png", make([]byte, maxChatAttachmentBytes+1)); !errors.Is(err, ErrChatAttachmentInvalid) {
		t.Fatalf("oversize = %v", err)
	}
}

func TestChatStageFileCopiesIntoIgnoredDropDir(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	staged, err := service.StageChatFile(context.Background(), sessionID,
		"Release notes.txt", []byte("notes"))
	if err != nil {
		t.Fatal(err)
	}
	if staged.Path != ".icode/drops/Release notes.txt" || staged.Name != "Release notes.txt" || staged.Size != 5 {
		t.Fatalf("staged = %+v", staged)
	}
	data, err := os.ReadFile(filepath.Join(target.Path, ".icode", "drops", "Release notes.txt"))
	if err != nil || string(data) != "notes" {
		t.Fatalf("drop file = %q, %v", data, err)
	}
	gitignore, err := os.ReadFile(filepath.Join(target.Path, ".icode", "drops", ".gitignore"))
	if err != nil || string(gitignore) != "*\n" {
		t.Fatalf("gitignore = %q, %v", gitignore, err)
	}
	second, err := service.StageChatFile(context.Background(), sessionID,
		"Release notes.txt", []byte("again"))
	if err != nil {
		t.Fatal(err)
	}
	if second.Path == staged.Path || second.Name == staged.Name {
		t.Fatalf("duplicate staged with the same name: %+v", second)
	}
	if _, err := service.StageChatFile(context.Background(), sessionID, "empty.txt", nil); !errors.Is(err, ErrChatAttachmentInvalid) {
		t.Fatalf("empty = %v", err)
	}
	if _, err := service.StageChatFile(context.Background(), sessionID, "big.bin",
		make([]byte, protocol.MaxChatStagedFileBytes+1)); !errors.Is(err, ErrChatAttachmentInvalid) {
		t.Fatalf("oversize = %v", err)
	}
}

func TestChatStageFileRejectsSymlinkedDropDir(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	link := filepath.Join(target.Path, ".icode")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if _, err := service.StageChatFile(context.Background(), result.Session.ID,
		"notes.txt", []byte("notes")); !errors.Is(err, ErrChatAttachmentInvalid) {
		t.Fatalf("symlinked drops = %v", err)
	}
	if _, err := os.Stat(filepath.Join(outside, "drops", "notes.txt")); !os.IsNotExist(err) {
		t.Fatalf("wrote outside the worktree: %v", err)
	}
}

func TestDeletingQueuedPromptRestoresAttachments(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	// Keep a turn active: a queue item added while the session is idle is
	// dispatched immediately, which would already consume the attachments.
	if _, err := service.PromptChat(context.Background(), sessionID, "first"); err != nil {
		t.Fatal(err)
	}
	attachment, err := service.UploadChatAttachment(context.Background(), sessionID,
		"restored.png", "image/png", []byte("png"))
	if err != nil {
		t.Fatal(err)
	}
	queueID, err := service.QueueChatWithAttachments(context.Background(), sessionID,
		"later", "desk", []string{attachment.AttachmentID})
	if err != nil {
		t.Fatal(err)
	}
	if staged, err := service.ChatAttachments(context.Background(), sessionID); err != nil || len(staged) != 0 {
		t.Fatalf("staged while queued = %+v, %v", staged, err)
	}
	if err := service.DeleteQueuedChat(context.Background(), sessionID, queueID); err != nil {
		t.Fatal(err)
	}
	staged, err := service.ChatAttachments(context.Background(), sessionID)
	if err != nil || len(staged) != 1 || staged[0].AttachmentID != attachment.AttachmentID {
		t.Fatalf("restored attachments = %+v, %v", staged, err)
	}
}

func TestChatHandoffToTerminalResumesProviderConversation(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	spawner := &fakeSpawner{}
	service.pty = ptyx.NewManager(ptyx.ManagerOptions{Spawner: spawner})
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat, Title: "Fix the rule",
	})
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := service.HandoffChatToTerminal(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if handoff.Session.Kind != KindTerminal || handoff.Session.State != StateLive ||
		handoff.Session.ID == result.Session.ID || handoff.Session.Title != "Fix the rule" {
		t.Fatalf("handoff = %+v", handoff.Session)
	}
	_, config := spawner.last()
	joined := strings.Join(config.Argv, " ")
	if !strings.Contains(joined, "--resume handle-1") {
		t.Fatalf("argv = %v", config.Argv)
	}
	original, err := service.Get(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if original.State != StateExited {
		t.Fatalf("chat state = %q", original.State)
	}
}

func TestChatHandoffRequiresProviderHandle(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	store, err := service.mustStore()
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().SetProviderHandle(context.Background(), result.Session.ID, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := service.HandoffChatToTerminal(context.Background(), result.Session.ID); !errors.Is(err, ErrChatHandoffUnavailable) {
		t.Fatalf("handoff = %v", err)
	}
}

func TestChatQueueCarriesAttachments(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	attachment, err := service.UploadChatAttachment(context.Background(), sessionID,
		"queued.png", "image/png", []byte("png"))
	if err != nil {
		t.Fatal(err)
	}
	first, err := service.PromptChat(context.Background(), sessionID, "first")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.QueueChatWithAttachments(context.Background(), sessionID,
		"second", "desk", []string{attachment.AttachmentID}); err != nil {
		t.Fatal(err)
	}
	if staged, err := service.ChatAttachments(context.Background(), sessionID); err != nil || len(staged) != 0 {
		t.Fatalf("reserved attachment still staged = %+v, %v", staged, err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: first, Seq: 1})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: first, Seq: 2,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	deadline := time.Now().Add(2 * time.Second)
	for {
		fake.mu.Lock()
		prompts := append([]ChatTurn(nil), fake.prompts...)
		fake.mu.Unlock()
		dispatched := false
		for _, prompt := range prompts {
			if prompt.Prompt == "second" && len(prompt.Attachments) == 1 && prompt.Attachments[0] == attachment.Path {
				dispatched = true
			}
		}
		if dispatched {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("queued prompt with attachment was not dispatched: %+v", prompts)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func waitForCondition(t *testing.T, description string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if check() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("%s", description)
}

func chatPayloadState(item hostdata.ChatItem) string {
	var payload map[string]any
	if json.Unmarshal([]byte(item.Payload), &payload) != nil {
		return ""
	}
	state, _ := payload["state"].(string)
	return state
}

func waitMainItemState(t *testing.T, service *Service, sessionID, kind, state string) hostdata.ChatItem {
	t.Helper()
	var found hostdata.ChatItem
	waitForCondition(t, kind+" did not reach "+state, func() bool {
		page, err := service.ChatHistory(context.Background(), sessionID, 0, 100)
		if err != nil {
			return false
		}
		for _, item := range page.Items {
			if item.Kind == kind && chatPayloadState(item) == state {
				found = item
				return true
			}
		}
		return false
	})
	return found
}

func TestChatWorkEventsScopeHistoryAndStop(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "run things")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"id":"task_shell","taskId":"task_shell","kind":"command","label":"pnpm dev","state":"working","startedAt":1700000000000,"backgrounded":true}`),
	})
	fake.emit(ChatEvent{
		Type: "subagent.updated", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"id":"agent_1","groupId":"` + turnID + `","label":"Audit","state":"working","startedAt":1700000000000,"taskId":"task_agent"}`),
	})
	fake.emit(ChatEvent{
		Type: "message.completed", TurnID: turnID, Seq: 4,
		Data: json.RawMessage(`{"messageId":"child_m1","text":"subagent reply","agentId":"agent_1"}`),
	})
	fake.emit(ChatEvent{
		Type: "tool.started", TurnID: turnID, Seq: 5,
		Data: json.RawMessage(`{"toolCallId":"ct1","name":"Read","input":{"file_path":"main.go"},"agentId":"agent_1"}`),
	})
	fake.emit(ChatEvent{
		Type: "tool.completed", TurnID: turnID, Seq: 6,
		Data: json.RawMessage(`{"toolCallId":"ct1","result":"package main","agentId":"agent_1"}`),
	})

	page := waitChatItems(t, service, sessionID, 2)
	if !page.SupportsTaskStop {
		t.Fatal("live stopper was not advertised")
	}
	if len(page.Items) != 2 {
		t.Fatalf("main history includes scoped child rows: %+v", page.Items)
	}
	kinds := map[string]bool{}
	for _, item := range page.Items {
		if item.AgentID != "" {
			t.Fatalf("main item has agent scope: %+v", item)
		}
		kinds[item.Kind] = true
	}
	if !kinds["background_task.updated"] || !kinds["subagent.updated"] {
		t.Fatalf("main work kinds = %+v", kinds)
	}

	// tool.started and tool.completed upsert the same row, like the main journal.
	waitForCondition(t, "subagent history incomplete", func() bool {
		sub, err := service.ChatSubagentHistory(context.Background(), sessionID, "agent_1", 0, 50)
		return err == nil && len(sub.Items) == 2
	})
	sub, err := service.ChatSubagentHistory(context.Background(), sessionID, "agent_1", 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if sub.HasMore || len(sub.Items) != 2 {
		t.Fatalf("subagent history = %+v", sub)
	}
	for _, item := range sub.Items {
		if item.AgentID != "agent_1" {
			t.Fatalf("subagent item scope = %+v", item)
		}
	}
	if sub.Items[0].Kind != "message.completed" || sub.Items[1].Kind != "tool.started" {
		t.Fatalf("subagent item order = %+v", sub.Items)
	}
	if !strings.Contains(sub.Items[1].Payload, `"result":"package main"`) {
		t.Fatalf("subagent tool payload = %s", sub.Items[1].Payload)
	}
	newest, err := service.ChatSubagentHistory(context.Background(), sessionID, "agent_1", 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !newest.HasMore || len(newest.Items) != 1 || newest.Items[0].Kind != "tool.started" {
		t.Fatalf("newest subagent page = %+v", newest)
	}
	older, err := service.ChatSubagentHistory(context.Background(), sessionID, "agent_1", newest.Items[0].Ordinal, 10)
	if err != nil {
		t.Fatal(err)
	}
	if older.HasMore || len(older.Items) != 1 || older.Items[0].Kind != "message.completed" {
		t.Fatalf("older subagent page = %+v", older)
	}
	if other, err := service.ChatSubagentHistory(context.Background(), sessionID, "agent_missing", 0, 50); err != nil || len(other.Items) != 0 {
		t.Fatalf("missing subagent history = %+v, %v", other, err)
	}

	if err := service.StopBackgroundTask(context.Background(), sessionID, "task_shell"); err != nil {
		t.Fatal(err)
	}
	if err := service.StopBackgroundTask(context.Background(), sessionID, ""); err != nil {
		t.Fatal(err)
	}
	stopped := fake.stoppedTasks()
	if len(stopped) != 2 || stopped[0] != "task_shell" || stopped[1] != "" {
		t.Fatalf("stopped tasks = %+v", stopped)
	}

	fake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: turnID, Seq: 7,
		Data: json.RawMessage(`{"id":"task_shell","taskId":"task_shell","kind":"command","label":"pnpm dev","state":"done","startedAt":1700000000000,"settledAt":1700000005000}`),
	})
	fake.emit(ChatEvent{
		Type: "subagent.updated", TurnID: turnID, Seq: 8,
		Data: json.RawMessage(`{"id":"agent_1","groupId":"` + turnID + `","label":"Audit","state":"completed","startedAt":1700000000000,"settledAt":1700000005000}`),
	})
	waitMainItemState(t, service, sessionID, "background_task.updated", "done")
	waitMainItemState(t, service, sessionID, "subagent.updated", "completed")
}

func TestChatBackgroundWorkHoldsActivityAndWakeTurn(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "start dev server")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"id":"task_shell","taskId":"task_shell","kind":"command","label":"pnpm dev","state":"working","startedAt":1700000000000,"backgrounded":true}`),
	})
	waitChatItems(t, service, sessionID, 1)
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, sessionID, turnID, "completed")
	waitForCondition(t, "shell background task did not hold monitoring", func() bool {
		snapshot, err := service.Get(context.Background(), sessionID)
		return err == nil && snapshot.Activity.State == activity.StateWorking &&
			snapshot.Activity.WorkingMode == activity.WorkingModeMonitoring
	})

	// A task notification wake turn is accepted without a user prompt.
	const autoTurn = "auto_ses_1"
	fake.emit(ChatEvent{Type: "turn.started", TurnID: autoTurn, Seq: 4, Data: json.RawMessage(`{"auto":true}`)})
	waitChatTurn(t, service, sessionID, autoTurn, "streaming")
	fake.emit(ChatEvent{Type: "message.completed", TurnID: autoTurn, Seq: 5,
		Data: json.RawMessage(`{"messageId":"wake_m1","text":"build finished"}`)})
	fake.emit(ChatEvent{Type: "turn.completed", TurnID: autoTurn, Seq: 6,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, sessionID, autoTurn, "completed")
	page, err := service.ChatHistory(context.Background(), sessionID, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	foundAuto := false
	for _, turn := range page.Turns {
		if turn.TurnID == autoTurn {
			foundAuto = true
			if turn.Prompt != "" {
				t.Fatalf("auto turn prompt = %q", turn.Prompt)
			}
		}
	}
	if !foundAuto {
		t.Fatalf("auto turn missing from %+v", page.Turns)
	}
	waitForCondition(t, "background task finished but activity stayed working", func() bool {
		snapshot, err := service.Get(context.Background(), sessionID)
		return err == nil && snapshot.Activity.State == activity.StateWorking &&
			snapshot.Activity.WorkingMode == activity.WorkingModeMonitoring
	})

	fake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: turnID, Seq: 7,
		Data: json.RawMessage(`{"id":"task_shell","taskId":"task_shell","kind":"command","label":"pnpm dev","state":"done","startedAt":1700000000000,"settledAt":1700000005000}`),
	})
	waitForCondition(t, "finished background task did not release activity", func() bool {
		snapshot, err := service.Get(context.Background(), sessionID)
		return err == nil && snapshot.Activity.State == activity.StateIdle &&
			snapshot.Activity.WorkingMode == ""
	})

	// Running background agents count as ordinary working, not monitoring.
	agentResult, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	agentSessionID := agentResult.Session.ID
	agentTurn, err := service.PromptChat(context.Background(), agentSessionID, "delegate")
	if err != nil {
		t.Fatal(err)
	}
	agentFake := chat.sessions[1]
	agentFake.emit(ChatEvent{Type: "turn.started", TurnID: agentTurn, Seq: 1})
	agentFake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: agentTurn, Seq: 2,
		Data: json.RawMessage(`{"id":"task_agent","taskId":"task_agent","kind":"agent","label":"Audit","state":"working","startedAt":1700000000000,"backgrounded":true,"agentId":"agent_1"}`),
	})
	agentFake.emit(ChatEvent{
		Type: "subagent.updated", TurnID: agentTurn, Seq: 3,
		Data: json.RawMessage(`{"id":"agent_1","groupId":"` + agentTurn + `","label":"Audit","state":"working","startedAt":1700000000000,"taskId":"task_agent"}`),
	})
	waitChatItems(t, service, agentSessionID, 2)
	agentFake.emit(ChatEvent{Type: "turn.completed", TurnID: agentTurn, Seq: 4,
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	waitChatTurn(t, service, agentSessionID, agentTurn, "completed")
	waitForCondition(t, "background agent did not hold working", func() bool {
		snapshot, err := service.Get(context.Background(), agentSessionID)
		return err == nil && snapshot.Activity.State == activity.StateWorking &&
			snapshot.Activity.WorkingMode == ""
	})
	agentFake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: agentTurn, Seq: 5,
		Data: json.RawMessage(`{"id":"task_agent","taskId":"task_agent","kind":"agent","label":"Audit","state":"done","startedAt":1700000000000,"settledAt":1700000005000}`),
	})
	agentFake.emit(ChatEvent{
		Type: "subagent.updated", TurnID: agentTurn, Seq: 6,
		Data: json.RawMessage(`{"id":"agent_1","groupId":"` + agentTurn + `","label":"Audit","state":"completed","startedAt":1700000000000,"settledAt":1700000005000}`),
	})
	waitForCondition(t, "settled agent did not release activity", func() bool {
		snapshot, err := service.Get(context.Background(), agentSessionID)
		return err == nil && snapshot.Activity.State == activity.StateIdle
	})
}

func TestChatStopSettlesIncarnationWork(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, target := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: target.ID, Harness: "claude", Kind: KindChat,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChat(context.Background(), sessionID, "work")
	if err != nil {
		t.Fatal(err)
	}
	fake := chat.sessions[0]
	fake.emit(ChatEvent{Type: "turn.started", TurnID: turnID, Seq: 1})
	fake.emit(ChatEvent{
		Type: "background_task.updated", TurnID: turnID, Seq: 2,
		Data: json.RawMessage(`{"id":"task_shell","taskId":"task_shell","kind":"command","label":"dev","state":"working","startedAt":1700000000000,"backgrounded":true}`),
	})
	fake.emit(ChatEvent{
		Type: "subagent.updated", TurnID: turnID, Seq: 3,
		Data: json.RawMessage(`{"id":"agent_1","groupId":"` + turnID + `","label":"Audit","state":"working","startedAt":1700000000000}`),
	})
	waitChatItems(t, service, sessionID, 2)
	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	waitMainItemState(t, service, sessionID, "background_task.updated", "idle")
	waitMainItemState(t, service, sessionID, "subagent.updated", "stopped")
}
