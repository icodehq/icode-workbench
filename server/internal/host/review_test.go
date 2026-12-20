package host

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func newReviewTestAgent(t *testing.T) (*Agent, *fakeBackend) {
	t.Helper()
	store, err := hostdata.Open(filepath.Join(t.TempDir(), "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	now := time.Now().UTC()
	path := t.TempDir()
	repo := hostdata.Repository{
		ID: "repo_1", Path: path, PathKey: hostdata.PathKey(path),
		Name: "atlas", DefaultBranch: "main", CreatedAt: now, UpdatedAt: now,
	}
	worktree := hostdata.Worktree{
		ID: "wt_1", RepoID: repo.ID, Kind: hostdata.WorktreeKindPrimary,
		Path: path, PathKey: hostdata.PathKey(path), Branch: "feature/x",
		BaseRef: "main", BaseOID: strings.Repeat("a", 40),
		State: hostdata.WorktreeStateReady, CreatedAt: now, UpdatedAt: now,
	}
	if err := store.WithTx(context.Background(), func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(context.Background(), repo, worktree)
	}); err != nil {
		t.Fatal(err)
	}
	backend := &fakeBackend{}
	return &Agent{store: store, backend: backend}, backend
}

func TestReviewThreadRPCs(t *testing.T) {
	agent, _ := newReviewTestAgent(t)
	ctx := context.Background()

	created, err := agent.handleRequest(ctx, protocol.MethodReviewCreateThread, mustJSON(t, protocol.ReviewCreateThreadParams{
		WorktreeID: "wt_1", FilePath: "src/auth/session.ts", OldPath: "src/session.ts",
		Side: "new", Line: 42, Excerpt: "const token = await refresh()", Scope: "unstaged",
		Body: "Handle a missing refresh token",
	}))
	if err != nil {
		t.Fatal(err)
	}
	thread := created.(protocol.ReviewThreadResult).Thread
	if !strings.HasPrefix(thread.ID, "rvt_") || thread.FilePath != "src/auth/session.ts" ||
		thread.OldPath != "src/session.ts" || len(thread.Comments) != 1 ||
		thread.Comments[0].SentAt != nil || thread.ResolvedAt != nil {
		t.Fatalf("created thread = %+v", thread)
	}

	listed, err := agent.handleRequest(ctx, protocol.MethodReviewList,
		mustJSON(t, protocol.ReviewListParams{WorktreeID: "wt_1"}))
	if err != nil {
		t.Fatal(err)
	}
	list := listed.(protocol.ReviewListResult)
	if len(list.Threads) != 1 || len(list.Views) != 0 {
		t.Fatalf("list = %+v", list)
	}

	commentID := thread.Comments[0].ID
	updated, err := agent.handleRequest(ctx, protocol.MethodReviewUpdateComment, mustJSON(t, protocol.ReviewUpdateCommentParams{
		WorktreeID: "wt_1", ThreadID: thread.ID, CommentID: commentID, Body: "Edited comment",
	}))
	if err != nil || updated.(protocol.ReviewThreadResult).Thread.Comments[0].Body != "Edited comment" {
		t.Fatalf("update = %+v err=%v", updated, err)
	}

	sent, err := agent.handleRequest(ctx, protocol.MethodReviewMarkSent, mustJSON(t, protocol.ReviewMarkSentParams{
		WorktreeID: "wt_1", CommentIDs: []string{commentID}, SessionID: "ses_1", Label: "Claude Code",
	}))
	if err != nil {
		t.Fatal(err)
	}
	sentThreads := sent.(protocol.ReviewMarkSentResult).Threads
	if len(sentThreads) != 1 || sentThreads[0].Comments[0].SentAt == nil ||
		sentThreads[0].Comments[0].SentToLabel != "Claude Code" {
		t.Fatalf("sent = %+v", sent)
	}

	if _, err := agent.handleRequest(ctx, protocol.MethodReviewUpdateComment, mustJSON(t, protocol.ReviewUpdateCommentParams{
		WorktreeID: "wt_1", ThreadID: thread.ID, CommentID: commentID, Body: "Late edit",
	})); err == nil {
		t.Fatal("expected sent comment edit to fail")
	} else if rpc, ok := err.(*protocol.RPCError); !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrReviewCommentSent {
		t.Fatalf("sent edit error = %+v", err)
	}

	resolved, err := agent.handleRequest(ctx, protocol.MethodReviewSetResolved, mustJSON(t, protocol.ReviewSetResolvedParams{
		WorktreeID: "wt_1", ThreadID: thread.ID, Resolved: true,
	}))
	if err != nil || resolved.(protocol.ReviewThreadResult).Thread.ResolvedAt == nil {
		t.Fatalf("resolve = %+v err=%v", resolved, err)
	}

	reopened, err := agent.handleRequest(ctx, protocol.MethodReviewAddComment, mustJSON(t, protocol.ReviewAddCommentParams{
		WorktreeID: "wt_1", ThreadID: thread.ID, Body: "One more thing",
	}))
	if err != nil {
		t.Fatal(err)
	}
	reopenedThread := reopened.(protocol.ReviewThreadResult).Thread
	if reopenedThread.ResolvedAt != nil || len(reopenedThread.Comments) != 2 ||
		reopenedThread.Comments[1].SentAt != nil || reopenedThread.Comments[1].Body != "One more thing" {
		t.Fatalf("reopened thread = %+v", reopenedThread)
	}

	viewed, err := agent.handleRequest(ctx, protocol.MethodReviewSetView, mustJSON(t, protocol.ReviewSetViewParams{
		WorktreeID: "wt_1", FilePath: "src/auth/session.ts", DiffHash: "h1", Viewed: true,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if views := viewed.(protocol.ReviewSetViewResult).Views; len(views) != 1 || views[0].DiffHash != "h1" {
		t.Fatalf("views = %+v", views)
	}

	if _, err := agent.handleRequest(ctx, protocol.MethodReviewDeleteThread, mustJSON(t, protocol.ReviewThreadParams{
		WorktreeID: "wt_1", ThreadID: thread.ID,
	})); err != nil {
		t.Fatal(err)
	}
	listed, err = agent.handleRequest(ctx, protocol.MethodReviewList,
		mustJSON(t, protocol.ReviewListParams{WorktreeID: "wt_1"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.(protocol.ReviewListResult).Threads) != 0 {
		t.Fatalf("threads after delete = %+v", listed)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodReviewDeleteThread, mustJSON(t, protocol.ReviewThreadParams{
		WorktreeID: "wt_1", ThreadID: thread.ID,
	})); err == nil {
		t.Fatal("expected missing delete to fail")
	} else if rpc, ok := err.(*protocol.RPCError); !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrReviewNotFound {
		t.Fatalf("missing delete error = %+v", err)
	}
}

func TestReviewRPCValidation(t *testing.T) {
	agent, _ := newReviewTestAgent(t)
	ctx := context.Background()
	bad := []struct {
		method string
		params any
	}{
		{protocol.MethodReviewCreateThread, protocol.ReviewCreateThreadParams{
			WorktreeID: "wt_1", FilePath: "src/a.ts", Side: "new", Line: 1, Scope: "unstaged", Body: " ",
		}},
		{protocol.MethodReviewCreateThread, protocol.ReviewCreateThreadParams{
			WorktreeID: "wt_1", FilePath: "src/a.ts", Side: "sideways", Line: 1, Scope: "unstaged", Body: "note",
		}},
		{protocol.MethodReviewCreateThread, protocol.ReviewCreateThreadParams{
			WorktreeID: "wt_1", FilePath: "src/a.ts", Side: "new", Line: 1, Scope: "unstaged",
			Body: strings.Repeat("x", 2001),
		}},
		{protocol.MethodReviewCreateThread, protocol.ReviewCreateThreadParams{
			WorktreeID: "wt_missing", FilePath: "src/a.ts", Side: "new", Line: 1, Scope: "unstaged", Body: "note",
		}},
		{protocol.MethodReviewList, protocol.ReviewListParams{WorktreeID: ""}},
	}
	for _, tc := range bad {
		if _, err := agent.handleRequest(ctx, tc.method, mustJSON(t, tc.params)); err == nil {
			t.Fatalf("%s %+v: expected validation error", tc.method, tc.params)
		}
	}
}

func TestTerminalPromptRPC(t *testing.T) {
	_, backend := newReviewTestAgent(t)
	agent := &Agent{backend: backend}
	ctx := context.Background()

	result, err := agent.handleRequest(ctx, protocol.MethodSessionTerminalPrompt, mustJSON(t, protocol.SessionTerminalPromptParams{
		SessionID: "ses_1", Text: "Review this",
	}))
	if err != nil {
		t.Fatal(err)
	}
	prompt := result.(protocol.SessionTerminalPromptResult)
	if prompt.Status != "sent" || !prompt.Pasted || !prompt.Submitted {
		t.Fatalf("prompt = %+v", prompt)
	}

	backend.terminalPromptResult = session.TerminalPromptResult{Status: "partial", Pasted: true, Reason: "agent_not_ready"}
	result, err = agent.handleRequest(ctx, protocol.MethodSessionTerminalPrompt, mustJSON(t, protocol.SessionTerminalPromptParams{
		SessionID: "ses_1", Text: "Review this",
	}))
	if err != nil {
		t.Fatal(err)
	}
	partial := result.(protocol.SessionTerminalPromptResult)
	if partial.Status != "partial" || !partial.Pasted || partial.Submitted || partial.Reason != "agent_not_ready" {
		t.Fatalf("partial prompt = %+v", partial)
	}

	backend.terminalPromptResult = session.TerminalPromptResult{}
	backend.terminalPromptErr = session.ErrAgentNeedsInput
	if _, err := agent.handleRequest(ctx, protocol.MethodSessionTerminalPrompt, mustJSON(t, protocol.SessionTerminalPromptParams{
		SessionID: "ses_1", Text: "Review this",
	})); err == nil {
		t.Fatal("expected needs-input error")
	} else if rpc, ok := err.(*protocol.RPCError); !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrAgentNeedsInput {
		t.Fatalf("error = %+v", err)
	}
}
