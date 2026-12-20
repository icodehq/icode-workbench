package hostdata

import (
	"context"
	"errors"
	"testing"
	"time"
)

func seedReviewThread(t *testing.T, store *Store, worktreeID, id string, line int) ReviewThread {
	t.Helper()
	now := testClock
	if _, err := store.Review().CreateThread(context.Background(), ReviewThread{
		ID:         id,
		WorktreeID: worktreeID,
		FilePath:   "src/auth/session.ts",
		Side:       ReviewSideNew,
		Line:       line,
		Excerpt:    "const existing = pendingRefresh.get(session.refreshToken)",
		Scope:      ReviewScopeUnstaged,
		CreatedAt:  now,
		UpdatedAt:  now,
	}, ReviewComment{
		ID:        id + "_c1",
		Body:      "first comment",
		CreatedAt: now,
		UpdatedAt: now,
	}); err != nil {
		t.Fatalf("create review thread: %v", err)
	}
	threads, err := store.Review().ListThreads(context.Background(), worktreeID)
	if err != nil {
		t.Fatalf("list review threads: %v", err)
	}
	for _, thread := range threads {
		if thread.ID == id {
			return thread
		}
	}
	t.Fatalf("review thread %s not listed", id)
	return ReviewThread{}
}

func TestReviewThreadLifecycle(t *testing.T) {
	store := openTestStore(t)
	repo, worktree := seedRepoAndPrimary(t, store)
	_ = repo
	ctx := context.Background()
	now := testClock

	thread := seedReviewThread(t, store, worktree.ID, "rv_1", 15)
	if len(thread.Comments) != 1 || thread.Comments[0].Body != "first comment" {
		t.Fatalf("created thread comments = %+v", thread.Comments)
	}

	comment, err := store.Review().AddComment(ctx, worktree.ID, "rv_1", ReviewComment{
		ID:        "rv_1_c2",
		Body:      "reply",
		CreatedAt: now.Add(time.Minute),
		UpdatedAt: now.Add(time.Minute),
	})
	if err != nil {
		t.Fatalf("add review comment: %v", err)
	}
	if len(comment.Comments) != 2 {
		t.Fatalf("comments after add = %d, want 2", len(comment.Comments))
	}

	edited, err := store.Review().UpdateCommentBody(ctx, worktree.ID, "rv_1", "rv_1_c1", "edited", now.Add(2*time.Minute))
	if err != nil {
		t.Fatalf("edit review comment: %v", err)
	}
	if edited.Comments[0].Body != "edited" {
		t.Fatalf("edited comment body = %q", edited.Comments[0].Body)
	}

	sentAt := now.Add(3 * time.Minute)
	sent, err := store.Review().MarkCommentsSent(ctx, worktree.ID, []string{"rv_1_c1", "rv_1_c2"}, "ses_1", "Claude Code", sentAt)
	if err != nil {
		t.Fatalf("mark review comments sent: %v", err)
	}
	if len(sent) != 1 || len(sent[0].Comments) != 2 {
		t.Fatalf("sent threads = %+v", sent)
	}
	for _, c := range sent[0].Comments {
		if c.SentAt == nil || !c.SentAt.Equal(sentAt) || c.SentToSessionID != "ses_1" || c.SentToLabel != "Claude Code" {
			t.Fatalf("sent comment = %+v", c)
		}
	}

	if _, err := store.Review().UpdateCommentBody(ctx, worktree.ID, "rv_1", "rv_1_c1", "late edit", now.Add(4*time.Minute)); !errors.Is(err, ErrReviewCommentSent) {
		t.Fatalf("edit sent comment error = %v, want ErrReviewCommentSent", err)
	}

	// A comment added after delivery is pending and is marked independently.
	added, err := store.Review().AddComment(ctx, worktree.ID, "rv_1", ReviewComment{
		ID:        "rv_1_c3",
		Body:      "follow-up",
		CreatedAt: now.Add(5 * time.Minute),
		UpdatedAt: now.Add(5 * time.Minute),
	})
	if err != nil {
		t.Fatalf("add follow-up comment: %v", err)
	}
	if added.Comments[2].SentAt != nil {
		t.Fatalf("follow-up comment should be pending: %+v", added.Comments[2])
	}
	sent, err = store.Review().MarkCommentsSent(ctx, worktree.ID, []string{"rv_1_c3"}, "ses_1", "Claude Code", now.Add(6*time.Minute))
	if err != nil {
		t.Fatalf("mark follow-up sent: %v", err)
	}
	if len(sent) != 1 || sent[0].Comments[2].SentAt == nil {
		t.Fatalf("follow-up thread not marked: %+v", sent)
	}
	// Already-sent comments stay at their original timestamp.
	if !sent[0].Comments[0].SentAt.Equal(sentAt) {
		t.Fatalf("first comment sentAt changed to %v", sent[0].Comments[0].SentAt)
	}

	resolved, err := store.Review().SetThreadResolved(ctx, worktree.ID, "rv_1", true, now.Add(7*time.Minute))
	if err != nil || resolved.ResolvedAt == nil {
		t.Fatalf("resolve thread: resolvedAt=%v err=%v", resolved.ResolvedAt, err)
	}
	// A reply reopens a resolved thread so the follow-up returns to pending review.
	replied, err := store.Review().AddComment(ctx, worktree.ID, "rv_1", ReviewComment{
		ID: "rv_1_c4", Body: "one more thing", CreatedAt: now.Add(7*time.Minute + 30*time.Second), UpdatedAt: now.Add(7*time.Minute + 30*time.Second),
	})
	if err != nil || replied.ResolvedAt != nil {
		t.Fatalf("reply should reopen resolved thread: resolvedAt=%v err=%v", replied.ResolvedAt, err)
	}
	resolved, err = store.Review().SetThreadResolved(ctx, worktree.ID, "rv_1", true, now.Add(7*time.Minute+45*time.Second))
	if err != nil || resolved.ResolvedAt == nil {
		t.Fatalf("re-resolve thread: resolvedAt=%v err=%v", resolved.ResolvedAt, err)
	}
	reopened, err := store.Review().SetThreadResolved(ctx, worktree.ID, "rv_1", false, now.Add(8*time.Minute))
	if err != nil || reopened.ResolvedAt != nil {
		t.Fatalf("reopen thread: resolvedAt=%v err=%v", reopened.ResolvedAt, err)
	}

	// Another worktree's thread is not visible or mutable through this worktree.
	other := testWorktree("wt_other", repo.ID, WorktreeKindManaged, WorktreeStateReady)
	if err := store.WithTx(ctx, func(tx *Tx) error { return tx.Worktrees().Insert(ctx, other) }); err != nil {
		t.Fatalf("seed other worktree: %v", err)
	}
	if _, err := store.Review().CreateThread(ctx, ReviewThread{
		ID: "rv_other", WorktreeID: other.ID, FilePath: "src/other.ts",
		Side: ReviewSideNew, Line: 1, Excerpt: "x", Scope: ReviewScopeUnstaged,
		CreatedAt: now, UpdatedAt: now,
	}, ReviewComment{ID: "rv_other_c1", Body: "other", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatalf("create other thread: %v", err)
	}
	if _, err := store.Review().AddComment(ctx, worktree.ID, "rv_other", ReviewComment{
		ID: "rv_other_c2", Body: "cross", CreatedAt: now, UpdatedAt: now,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-worktree add error = %v, want ErrNotFound", err)
	}
	threads, err := store.Review().ListThreads(ctx, worktree.ID)
	if err != nil || len(threads) != 1 || threads[0].ID != "rv_1" {
		t.Fatalf("worktree threads = %+v err=%v", threads, err)
	}
}

func TestReviewViewsAndDelete(t *testing.T) {
	store := openTestStore(t)
	_, worktree := seedRepoAndPrimary(t, store)
	ctx := context.Background()
	now := testClock

	seedReviewThread(t, store, worktree.ID, "rv_del", 5)
	if err := store.Review().SetFileViewed(ctx, worktree.ID, "src/auth/session.ts", "hash-1", true, now); err != nil {
		t.Fatalf("set viewed: %v", err)
	}
	views, err := store.Review().ListViews(ctx, worktree.ID)
	if err != nil || len(views) != 1 || views[0].DiffHash != "hash-1" {
		t.Fatalf("views = %+v err=%v", views, err)
	}
	if err := store.Review().SetFileViewed(ctx, worktree.ID, "src/auth/session.ts", "hash-2", true, now.Add(time.Minute)); err != nil {
		t.Fatalf("update viewed: %v", err)
	}
	views, _ = store.Review().ListViews(ctx, worktree.ID)
	if len(views) != 1 || views[0].DiffHash != "hash-2" {
		t.Fatalf("updated views = %+v", views)
	}
	if err := store.Review().SetFileViewed(ctx, worktree.ID, "src/auth/session.ts", "", false, now.Add(2*time.Minute)); err != nil {
		t.Fatalf("clear viewed: %v", err)
	}
	views, _ = store.Review().ListViews(ctx, worktree.ID)
	if len(views) != 0 {
		t.Fatalf("views after clear = %+v", views)
	}

	if err := store.Review().DeleteThread(ctx, worktree.ID, "rv_del"); err != nil {
		t.Fatalf("delete thread: %v", err)
	}
	threads, _ := store.Review().ListThreads(ctx, worktree.ID)
	if len(threads) != 0 {
		t.Fatalf("threads after delete = %+v", threads)
	}
	if err := store.Review().DeleteThread(ctx, worktree.ID, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete missing error = %v, want ErrNotFound", err)
	}
}
