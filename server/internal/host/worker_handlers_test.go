package host

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

type workerTestBackend struct {
	*fakeBackend
	worktree            workspace.Worktree
	worktrees           map[string]workspace.Worktree
	addErr              error
	createErr           error
	promptErr           error
	resumeErr           error
	stopErr             error
	getErr              error
	added               []workspace.AddWorktreeRequest
	created             []session.CreateRequest
	prompts             []string
	originPrompts       []struct{ text, origin, ref string }
	resumes             []string
	stops               []string
	removed             []string
	removedWorktrees    []string
	removedWithSessions []bool
	snap                session.Snapshot
	promptTurn          string
}

func (b *workerTestBackend) Worktree(_ context.Context, id string) (workspace.Worktree, error) {
	if wt, ok := b.worktrees[id]; ok {
		return wt, nil
	}
	return workspace.Worktree{}, workspace.ErrWorktreeNotFound
}

func newWorkerTestBackend() *workerTestBackend {
	return &workerTestBackend{
		fakeBackend: &fakeBackend{},
		worktree: workspace.Worktree{
			ID: "wt_new", RepoID: "repo_1", Kind: hostdata.WorktreeKindManaged,
			Path: "/work/wt_new", Branch: "icode/wt_new", State: hostdata.WorktreeStateReady,
		},
		snap:       session.Snapshot{ID: "ses_worker", WorktreeID: "wt_new", Kind: session.KindChat, State: session.StateLive},
		promptTurn: "trn_start",
	}
}

func (b *workerTestBackend) AddWorktree(_ context.Context, req workspace.AddWorktreeRequest) (workspace.Worktree, error) {
	b.added = append(b.added, req)
	if b.addErr != nil {
		return workspace.Worktree{}, b.addErr
	}
	return b.worktree, nil
}

func (b *workerTestBackend) Create(_ context.Context, req session.CreateRequest) (session.LaunchResult, error) {
	b.created = append(b.created, req)
	if b.createErr != nil {
		return session.LaunchResult{}, b.createErr
	}
	b.snap = session.Snapshot{
		ID: "ses_worker", WorktreeID: req.WorktreeID, Title: req.Title, Kind: req.Kind,
		Harness: req.Harness, ProviderID: req.ProviderID, State: session.StateLive,
		IncarnationID: "inc_worker",
	}
	return session.LaunchResult{Session: b.snap}, nil
}

func (b *workerTestBackend) PromptChat(_ context.Context, sessionID, text string) (string, error) {
	b.prompts = append(b.prompts, sessionID+": "+text)
	if b.promptErr != nil {
		return "", b.promptErr
	}
	return b.promptTurn, nil
}

func (b *workerTestBackend) PromptChatWithOrigin(_ context.Context, sessionID, text, origin, originRef string) (string, error) {
	b.originPrompts = append(b.originPrompts, struct{ text, origin, ref string }{text, origin, originRef})
	return b.promptTurn, nil
}

func (b *workerTestBackend) Resume(_ context.Context, id string) (session.LaunchResult, error) {
	b.resumes = append(b.resumes, id)
	if b.resumeErr != nil {
		return session.LaunchResult{}, b.resumeErr
	}
	b.snap.State = session.StateLive
	return session.LaunchResult{Session: b.snap}, nil
}

func (b *workerTestBackend) Stop(_ context.Context, id string) (session.Snapshot, error) {
	b.stops = append(b.stops, id)
	if b.stopErr != nil {
		return session.Snapshot{}, b.stopErr
	}
	b.snap.State = session.StateExited
	return b.snap, nil
}

func (b *workerTestBackend) Remove(_ context.Context, id string) (session.RemoveResult, error) {
	b.removed = append(b.removed, id)
	return session.RemoveResult{SessionID: id}, nil
}

func (b *workerTestBackend) RemoveWorktree(_ context.Context, id string, opts RemoveWorktreeOptions) (workspace.RemoveWorktreeResult, error) {
	b.removedWorktrees = append(b.removedWorktrees, id)
	b.removedWithSessions = append(b.removedWithSessions, opts.RemoveSessions)
	return workspace.RemoveWorktreeResult{WorktreeID: id}, nil
}

func (b *workerTestBackend) Get(_ context.Context, id string) (session.Snapshot, error) {
	if b.getErr != nil {
		return session.Snapshot{}, b.getErr
	}
	snap := b.snap
	snap.ID = id
	return snap, nil
}

func (b *workerTestBackend) SetActivity(state activity.State) {
	b.snap.Activity = activity.Summary{State: state}
}

func TestWorkerHandlersStartRollbackAndPromptFailure(t *testing.T) {
	ctx := context.Background()
	backend := newWorkerTestBackend()
	agent := &Agent{backend: backend}
	result, err := agent.handleRequest(ctx, protocol.MethodWorkerStart, mustJSON(t, protocol.WorkerStartParams{
		RepoID: "repo_1", Title: "Fix login", Prompt: "Fix it.",
		Harness: "claude", ProviderID: "prov_1", PermissionMode: "ask", Model: "claude-sonnet-4-5",
	}))
	if err != nil {
		t.Fatal(err)
	}
	started := result.(protocol.WorkerStartResult)
	if started.Worktree.ID != "wt_new" || started.Session.ID != "ses_worker" || started.TurnID != "trn_start" {
		t.Fatalf("worker start = %+v", started)
	}
	if len(backend.added) != 1 || backend.added[0].RepoID != "repo_1" ||
		backend.added[0].SuggestedBranch != "icode/fix-login" {
		t.Fatalf("add worktree = %+v", backend.added)
	}
	if len(backend.created) != 1 {
		t.Fatalf("create = %+v", backend.created)
	}
	req := backend.created[0]
	if req.WorktreeID != "wt_new" || req.Kind != session.KindChat || req.Harness != "claude" ||
		req.ProviderID != "prov_1" || req.PermissionMode != session.ChatPermissionAsk ||
		req.Model != "claude-sonnet-4-5" || req.Title != "Fix login" {
		t.Fatalf("create request = %+v", req)
	}
	if len(backend.prompts) != 1 || backend.prompts[0] != "ses_worker: Fix it." {
		t.Fatalf("prompts = %+v", backend.prompts)
	}

	// Session creation failure removes the freshly created worktree and branch.
	backend = newWorkerTestBackend()
	backend.createErr = errors.New("harness unavailable")
	if _, err := (&Agent{backend: backend}).handleRequest(ctx, protocol.MethodWorkerStart, mustJSON(t, protocol.WorkerStartParams{
		RepoID: "repo_1", Title: "T", Prompt: "P", Harness: "claude",
	})); err == nil {
		t.Fatal("expected create failure")
	}
	if len(backend.removedWorktrees) != 1 || backend.removedWorktrees[0] != "wt_new" ||
		len(backend.removedWithSessions) != 1 || !backend.removedWithSessions[0] {
		t.Fatalf("worktree cleanup = %+v sessions=%v", backend.removedWorktrees, backend.removedWithSessions)
	}

	// Prompt failure stops/removes the session and removes the worktree.
	backend = newWorkerTestBackend()
	backend.promptErr = errors.New("bridge unavailable")
	if _, err := (&Agent{backend: backend}).handleRequest(ctx, protocol.MethodWorkerStart, mustJSON(t, protocol.WorkerStartParams{
		RepoID: "repo_1", Title: "T", Prompt: "P", Harness: "claude",
	})); err == nil {
		t.Fatal("expected prompt failure")
	}
	if len(backend.stops) != 1 || len(backend.removed) != 1 || len(backend.removedWorktrees) != 1 {
		t.Fatalf("prompt cleanup stops=%v removed=%v worktrees=%v", backend.stops, backend.removed, backend.removedWorktrees)
	}
}

func TestWorkerHandlersStartInExistingWorktree(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	existing := workspace.Worktree{
		ID: "wt_existing", RepoID: "repo_1", Kind: hostdata.WorktreeKindManaged,
		Path: dir, Branch: "icode/existing", State: hostdata.WorktreeStateReady,
	}
	backend := newWorkerTestBackend()
	backend.worktrees = map[string]workspace.Worktree{existing.ID: existing}
	result, err := (&Agent{backend: backend}).handleRequest(ctx, protocol.MethodWorkerStart,
		mustJSON(t, protocol.WorkerStartParams{
			RepoID: "repo_1", WorktreeID: "wt_existing", Title: "Verify", Prompt: "Check it.", Harness: "claude",
		}))
	if err != nil {
		t.Fatal(err)
	}
	started := result.(protocol.WorkerStartResult)
	if started.Worktree.ID != "wt_existing" || started.Worktree.Branch != "icode/existing" ||
		started.Session.ID != "ses_worker" || started.TurnID != "trn_start" {
		t.Fatalf("worker start = %+v", started)
	}
	if len(backend.added) != 0 {
		t.Fatalf("existing placement created a worktree: %+v", backend.added)
	}
	if len(backend.created) != 1 || backend.created[0].WorktreeID != "wt_existing" {
		t.Fatalf("create = %+v", backend.created)
	}
	if len(backend.prompts) != 1 || backend.prompts[0] != "ses_worker: Check it." {
		t.Fatalf("prompts = %+v", backend.prompts)
	}
	if len(backend.removedWorktrees) != 0 {
		t.Fatalf("unexpected worktree removal: %+v", backend.removedWorktrees)
	}
}

func TestWorkerHandlersStartExistingWorktreeValidation(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	managed := workspace.Worktree{
		ID: "wt_existing", RepoID: "repo_1", Kind: hostdata.WorktreeKindManaged,
		Path: dir, Branch: "icode/existing", State: hostdata.WorktreeStateReady,
	}
	start := func(mutate func(*workerTestBackend), params protocol.WorkerStartParams) error {
		t.Helper()
		backend := newWorkerTestBackend()
		backend.worktrees = map[string]workspace.Worktree{managed.ID: managed}
		if mutate != nil {
			mutate(backend)
		}
		_, err := (&Agent{backend: backend}).handleRequest(ctx, protocol.MethodWorkerStart, mustJSON(t, params))
		if err == nil {
			return nil
		}
		if len(backend.added) != 0 || len(backend.created) != 0 {
			t.Fatalf("invalid start touched host state: added=%+v created=%+v", backend.added, backend.created)
		}
		return err
	}

	base := protocol.WorkerStartParams{
		RepoID: "repo_1", WorktreeID: "wt_existing", Title: "T", Prompt: "P", Harness: "claude",
	}

	combined := base
	combined.Branch = "icode/other"
	if err := start(nil, combined); err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
		t.Fatalf("worktree+branch = %v", err)
	}
	combined = base
	combined.BaseRef = "main"
	if err := start(nil, combined); err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
		t.Fatalf("worktree+base = %v", err)
	}
	if err := start(func(b *workerTestBackend) {
		primary := managed
		primary.Kind = hostdata.WorktreeKindPrimary
		b.worktrees[managed.ID] = primary
	}, base); err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
		t.Fatalf("primary worktree = %v", err)
	}
	foreign := base
	foreign.RepoID = "repo_2"
	if err := start(nil, foreign); err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
		t.Fatalf("foreign repo = %v", err)
	}
	missing := base
	missing.WorktreeID = "wt_missing"
	if err := start(nil, missing); err == nil || rpcErrorCode(t, err) != protocol.ErrWorktreeNotFound {
		t.Fatalf("missing worktree = %v", err)
	}
	if err := start(func(b *workerTestBackend) {
		removed := managed
		removed.State = hostdata.WorktreeStateMissing
		b.worktrees[managed.ID] = removed
	}, base); err == nil || rpcErrorCode(t, err) != protocol.ErrWorktreeNotReady {
		t.Fatalf("removed worktree = %v", err)
	}
	if err := start(func(b *workerTestBackend) {
		absent := managed
		absent.Path = filepath.Join(dir, "missing-dir")
		b.worktrees[managed.ID] = absent
	}, base); err == nil || rpcErrorCode(t, err) != protocol.ErrWorktreeNotReady {
		t.Fatalf("missing directory = %v", err)
	}
}

func TestWorkerHandlersStartExistingWorktreeFailureKeepsWorktree(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	existing := workspace.Worktree{
		ID: "wt_existing", RepoID: "repo_1", Kind: hostdata.WorktreeKindManaged,
		Path: dir, Branch: "icode/existing", State: hostdata.WorktreeStateReady,
	}
	params := protocol.WorkerStartParams{
		RepoID: "repo_1", WorktreeID: "wt_existing", Title: "T", Prompt: "P", Harness: "claude",
	}

	backend := newWorkerTestBackend()
	backend.worktrees = map[string]workspace.Worktree{existing.ID: existing}
	backend.createErr = errors.New("harness unavailable")
	if _, err := (&Agent{backend: backend}).handleRequest(ctx, protocol.MethodWorkerStart, mustJSON(t, params)); err == nil {
		t.Fatal("expected create failure")
	}
	if len(backend.removedWorktrees) != 0 || len(backend.removed) != 0 {
		t.Fatalf("create failure touched shared worktree: removed=%v worktrees=%v",
			backend.removed, backend.removedWorktrees)
	}

	backend = newWorkerTestBackend()
	backend.worktrees = map[string]workspace.Worktree{existing.ID: existing}
	backend.promptErr = errors.New("bridge unavailable")
	if _, err := (&Agent{backend: backend}).handleRequest(ctx, protocol.MethodWorkerStart, mustJSON(t, params)); err == nil {
		t.Fatal("expected prompt failure")
	}
	if len(backend.stops) != 1 || len(backend.removed) != 1 {
		t.Fatalf("prompt failure did not remove only its session: stops=%v removed=%v",
			backend.stops, backend.removed)
	}
	if len(backend.removedWorktrees) != 0 {
		t.Fatalf("prompt failure removed shared worktree: %+v", backend.removedWorktrees)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("shared worktree directory was touched: %v", err)
	}
}

func TestWorkerHandlersSendResumeAndStop(t *testing.T) {
	ctx := context.Background()
	backend := newWorkerTestBackend()
	agent := &Agent{backend: backend}
	result, err := agent.handleRequest(ctx, protocol.MethodWorkerSend, mustJSON(t, protocol.WorkerSendParams{
		SessionID: "ses_worker", Prompt: "Follow up.",
	}))
	if err != nil {
		t.Fatal(err)
	}
	sent := result.(protocol.WorkerSendResult)
	if sent.TurnID != "trn_start" || len(backend.resumes) != 0 || len(backend.prompts) != 1 {
		t.Fatalf("live send: result=%+v resumes=%v prompts=%v", sent, backend.resumes, backend.prompts)
	}

	backend.snap.State = session.StateExited
	backend.promptTurn = "trn_followup"
	result, err = agent.handleRequest(ctx, protocol.MethodWorkerSend, mustJSON(t, protocol.WorkerSendParams{
		SessionID: "ses_worker", Prompt: "After stop.",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if result.(protocol.WorkerSendResult).TurnID != "trn_followup" || len(backend.resumes) != 1 || backend.resumes[0] != "ses_worker" {
		t.Fatalf("resume send: result=%+v resumes=%v", result, backend.resumes)
	}

	// Bot sessions are not repository workers.
	backend.snap = session.Snapshot{ID: "ses_bot", BotID: "bot_1", Kind: session.KindChat, State: session.StateLive}
	if _, err := agent.handleRequest(ctx, protocol.MethodWorkerSend, mustJSON(t, protocol.WorkerSendParams{
		SessionID: "ses_bot", Prompt: "Nope",
	})); err == nil {
		t.Fatal("expected bot session rejection")
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodWorkerStop, mustJSON(t, protocol.WorkerStopParams{
		SessionID: "ses_bot",
	})); err == nil {
		t.Fatal("expected bot session stop rejection")
	}

	backend.snap = session.Snapshot{ID: "ses_worker", WorktreeID: "wt_new", Kind: session.KindChat, State: session.StateLive}
	result, err = agent.handleRequest(ctx, protocol.MethodWorkerStop, mustJSON(t, protocol.WorkerStopParams{SessionID: "ses_worker"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(backend.stops) != 1 || result.(protocol.SessionSnapshot).State != string(session.StateExited) {
		t.Fatalf("stop: result=%+v stops=%v", result, backend.stops)
	}
	// Stopping a terminal worker is a no-op.
	result, err = agent.handleRequest(ctx, protocol.MethodWorkerStop, mustJSON(t, protocol.WorkerStopParams{SessionID: "ses_worker"}))
	if err != nil || len(backend.stops) != 1 {
		t.Fatalf("second stop: result=%+v err=%v stops=%v", result, err, backend.stops)
	}
}

func TestBotWakeDeliversOnlyWhenLiveAndIdle(t *testing.T) {
	ctx := context.Background()
	backend := newWorkerTestBackend()
	backend.snap = session.Snapshot{
		ID: "ses_chat", BotID: "bot_1", Kind: session.KindChat, State: session.StateLive,
		Activity: activity.Summary{State: activity.StateIdle},
	}
	backend.promptTurn = "trn_wake"
	agent := &Agent{backend: backend}
	params := protocol.BotWakeParams{
		BotID: "bot_1", ChatID: "ses_chat", Text: "[Worker report] done",
		Origin: "worker", OriginRef: "wrk_1",
	}
	result, err := agent.handleRequest(ctx, protocol.MethodBotWake, mustJSON(t, params))
	if err != nil {
		t.Fatal(err)
	}
	woken := result.(protocol.BotWakeResult)
	if !woken.Delivered || woken.TurnID != "trn_wake" {
		t.Fatalf("wake = %+v", woken)
	}
	if len(backend.originPrompts) != 1 || backend.originPrompts[0].origin != "worker" ||
		backend.originPrompts[0].ref != "wrk_1" || backend.originPrompts[0].text != "[Worker report] done" {
		t.Fatalf("origin prompts = %+v", backend.originPrompts)
	}

	for _, tc := range []struct {
		name   string
		mutate func()
		reason string
	}{
		{"working", func() { backend.SetActivity(activity.StateWorking) }, "busy"},
		{"waiting", func() { backend.SetActivity(activity.StateWaiting) }, "waiting"},
		{"stopped", func() { backend.snap.State = session.StateExited }, "not_live"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend.snap.State = session.StateLive
			backend.SetActivity(activity.StateIdle)
			tc.mutate()
			result, err := agent.handleRequest(ctx, protocol.MethodBotWake, mustJSON(t, params))
			if err != nil {
				t.Fatal(err)
			}
			woken := result.(protocol.BotWakeResult)
			if woken.Delivered || woken.Reason != tc.reason {
				t.Fatalf("wake = %+v, want reason %q", woken, tc.reason)
			}
			if len(backend.originPrompts) != 1 {
				t.Fatalf("unexpected prompt: %+v", backend.originPrompts)
			}
		})
	}

	backend.snap.BotID = "bot_2"
	backend.snap.State = session.StateLive
	backend.SetActivity(activity.StateIdle)
	if _, err := agent.handleRequest(ctx, protocol.MethodBotWake, mustJSON(t, params)); err == nil {
		t.Fatal("expected bot mismatch error")
	}
	backend.getErr = session.ErrSessionNotFound
	result, err = agent.handleRequest(ctx, protocol.MethodBotWake, mustJSON(t, params))
	if err != nil || result.(protocol.BotWakeResult).Reason != "missing" {
		t.Fatalf("missing chat = %+v, %v", result, err)
	}
}
