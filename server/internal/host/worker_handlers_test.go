package host

import (
	"context"
	"errors"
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

func (b *workerTestBackend) RemoveWorktree(_ context.Context, id string, _ bool, removeSessions bool) (workspace.RemoveWorktreeResult, error) {
	b.removedWorktrees = append(b.removedWorktrees, id)
	b.removedWithSessions = append(b.removedWithSessions, removeSessions)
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
	if len(backend.added) != 1 || backend.added[0].RepoID != "repo_1" {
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
