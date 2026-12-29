package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func TestWorkerBranchSlug(t *testing.T) {
	overLong := strings.Repeat("a", 50)
	cases := []struct {
		title string
		want  string
	}{
		{"Fix login redirect", "fix-login-redirect"},
		{"FIX   login!!", "fix-login"},
		{"  --Hello--World--  ", "hello-world"},
		{"feat/ABC_123", "feat-abc-123"},
		{"修复登录问题", "worker"},
		{"🚀✨", "worker"},
		{"", "worker"},
		{"   ", "worker"},
		{"Fix 2FA login", "fix-2fa-login"},
		{overLong, strings.Repeat("a", 40)},
		{strings.Repeat("word ", 12), strings.TrimSuffix(strings.Repeat("word-", 8), "-")},
	}
	for _, tc := range cases {
		got := SlugifyWorkerTitle(tc.title)
		if got != tc.want {
			t.Fatalf("SlugifyWorkerTitle(%q) = %q, want %q", tc.title, got, tc.want)
		}
		if len(got) > 40 || strings.HasPrefix(got, "-") || strings.HasSuffix(got, "-") {
			t.Fatalf("SlugifyWorkerTitle(%q) = %q is not a clean slug", tc.title, got)
		}
	}
	if got := WorkerBranchBase("Fix login"); got != "icode/fix-login" {
		t.Fatalf("WorkerBranchBase = %q", got)
	}
	if got := WorkerBranchBase("修复登录"); got != "icode/worker" {
		t.Fatalf("WorkerBranchBase fallback = %q", got)
	}
}

func TestAddWorktreeSuggestedBranchAndCollisions(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)

	first, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/fix-login",
	})
	if err != nil {
		t.Fatalf("AddWorktree suggested: %v", err)
	}
	if first.Branch != "icode/fix-login" {
		t.Fatalf("first branch = %q", first.Branch)
	}
	second, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/fix-login",
	})
	if err != nil {
		t.Fatalf("AddWorktree collision 2: %v", err)
	}
	if second.Branch != "icode/fix-login-2" {
		t.Fatalf("second branch = %q", second.Branch)
	}
	third, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/fix-login",
	})
	if err != nil {
		t.Fatalf("AddWorktree collision 3: %v", err)
	}
	if third.Branch != "icode/fix-login-3" {
		t.Fatalf("third branch = %q", third.Branch)
	}

	// An explicit branch is honoured exactly and still rejects collisions.
	if _, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, Branch: "icode/fix-login",
	}); !errors.Is(err, ErrBranchExists) {
		t.Fatalf("explicit duplicate branch = %v, want ErrBranchExists", err)
	}

	// Suggested-branch collisions are bounded.
	for n := 1; n <= maxSuggestedBranchAttempts; n++ {
		name := "icode/exhausted"
		if n > 1 {
			name = name + "-" + strconv.Itoa(n)
		}
		gitRun(t, repoPath, "branch", name)
	}
	if _, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/exhausted",
	}); !errors.Is(err, ErrBranchExists) {
		t.Fatalf("exhausted suggested branch = %v, want ErrBranchExists", err)
	}
}

func TestRemoveWorktreeRequireMergedAndClean(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)

	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/checked",
	})
	if err != nil {
		t.Fatal(err)
	}
	require := RemoveWorktreeOptions{DeleteBranch: true, RequireMergedAndClean: true}

	// Untracked files make the worktree dirty.
	dirtyFile := filepath.Join(wt.Path, "dirty.txt")
	if err := os.WriteFile(dirtyFile, []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.RemoveWorktreeWithOptions(ctx, wt.ID, require); !errors.Is(err, ErrWorktreeDirty) {
		t.Fatalf("untracked removal = %v, want ErrWorktreeDirty", err)
	}
	if _, err := os.Stat(wt.Path); err != nil {
		t.Fatalf("dirty worktree was removed: %v", err)
	}
	if err := os.Remove(dirtyFile); err != nil {
		t.Fatal(err)
	}

	// A modified tracked file is also dirty.
	if err := os.WriteFile(filepath.Join(wt.Path, "README.md"), []byte("changed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.RemoveWorktreeWithOptions(ctx, wt.ID, require); !errors.Is(err, ErrWorktreeDirty) {
		t.Fatalf("modified removal = %v, want ErrWorktreeDirty", err)
	}
	gitRun(t, wt.Path, "checkout", "--", "README.md")

	// An unmerged commit blocks cleanup.
	if err := os.WriteFile(filepath.Join(wt.Path, "change.txt"), []byte("change\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, wt.Path, "add", "change.txt")
	gitRun(t, wt.Path, "commit", "-m", "worker change")
	if _, err := service.RemoveWorktreeWithOptions(ctx, wt.ID, require); !errors.Is(err, ErrWorktreeNotMerged) {
		t.Fatalf("unmerged removal = %v, want ErrWorktreeNotMerged", err)
	}
	if record, err := store.Worktrees().Get(ctx, wt.ID); err != nil || record.State != hostdata.WorktreeStateReady {
		t.Fatalf("unmerged worktree record = %+v, %v", record, err)
	}

	// After merging into the default branch the checkout is eligible.
	gitRun(t, repoPath, "merge", "--no-ff", "--no-edit", wt.Branch)
	result, err := service.RemoveWorktreeWithOptions(ctx, wt.ID, require)
	if err != nil {
		t.Fatalf("merged removal: %v", err)
	}
	if !result.BranchDeleted || result.BranchDeleteError != "" {
		t.Fatalf("merged removal result = %+v", result)
	}
	if _, err := os.Stat(wt.Path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("merged worktree path still exists: %v", err)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("merged worktree row = %v, want not found", err)
	}
	branches, err := service.ListBranches(ctx, repo.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, branch := range branches {
		if branch.Name == wt.Branch {
			t.Fatalf("merged branch %q was not deleted", wt.Branch)
		}
	}
}

func TestRemoveWorktreeRequireMergedChecksDefaultBranch(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)
	gitRun(t, repoPath, "branch", "base-feature")

	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, BaseRef: "base-feature", SuggestedBranch: "icode/default-merged",
	})
	if err != nil {
		t.Fatal(err)
	}
	if wt.BaseRef != "base-feature" {
		t.Fatalf("base ref = %q", wt.BaseRef)
	}
	if err := os.WriteFile(filepath.Join(wt.Path, "change.txt"), []byte("change\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, wt.Path, "add", "change.txt")
	gitRun(t, wt.Path, "commit", "-m", "worker change")
	// Merge into the repository default branch only, not the recorded base.
	gitRun(t, repoPath, "merge", "--no-ff", "--no-edit", wt.Branch)

	if _, err := service.RemoveWorktreeWithOptions(ctx, wt.ID, RemoveWorktreeOptions{
		DeleteBranch: true, RequireMergedAndClean: true,
	}); err != nil {
		t.Fatalf("default-branch merged removal: %v", err)
	}
}

func TestRemoveWorktreeRequireMergedAllowsMissingCheckout(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/missing",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(wt.Path); err != nil {
		t.Fatal(err)
	}
	result, err := service.RemoveWorktreeWithOptions(ctx, wt.ID, RemoveWorktreeOptions{
		DeleteBranch: true, RequireMergedAndClean: true,
	})
	if err != nil {
		t.Fatalf("missing checkout removal: %v", err)
	}
	if !result.BranchDeleted {
		t.Fatalf("result = %+v", result)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("worktree row = %v, want not found", err)
	}
}

func TestPruneStaleWorktreesRemovesDeletedProfileCheckout(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)

	stale := filepath.Join(t.TempDir(), "temp-profile-worktree")
	// Compare the checkout's leaf name: git prints worktree paths in its own
	// slash and letter-case form on Windows, which need not match filepath.Join.
	gitRun(t, repoPath, "worktree", "add", "-b", "temp/profile", stale)
	if out := gitRun(t, repoPath, "worktree", "list", "--porcelain"); !strings.Contains(out, "temp-profile-worktree") {
		t.Fatalf("worktree list missing temp checkout:\n%s", out)
	}
	if err := os.RemoveAll(stale); err != nil {
		t.Fatal(err)
	}
	if out := gitRun(t, repoPath, "worktree", "list", "--porcelain"); !strings.Contains(out, "prunable") {
		t.Fatalf("expected a prunable entry:\n%s", out)
	}
	if warnings := service.PruneStaleWorktrees(ctx); len(warnings) != 0 {
		t.Fatalf("prune warnings = %v", warnings)
	}
	out := gitRun(t, repoPath, "worktree", "list", "--porcelain")
	if strings.Contains(out, "temp-profile-worktree") || strings.Contains(out, "prunable") {
		t.Fatalf("stale worktree metadata survived prune:\n%s", out)
	}
	// The branch is kept so commits are never lost by pruning metadata.
	branches, err := service.ListBranches(ctx, repo.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, branch := range branches {
		if branch.Name == "temp/profile" {
			found = true
		}
	}
	if !found {
		t.Fatalf("branch temp/profile was removed; branches = %+v", branches)
	}
}

func TestReconcilePrunesStaleWorktreeMetadata(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/stale",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(wt.Path); err != nil {
		t.Fatal(err)
	}
	if out := gitRun(t, repoPath, "worktree", "list", "--porcelain"); !strings.Contains(out, "prunable") {
		t.Fatalf("expected prunable entry before reconcile:\n%s", out)
	}
	if _, err := service.Reconcile(ctx); err != nil {
		t.Fatalf("Reconcile: %v", err)
	}
	out := gitRun(t, repoPath, "worktree", "list", "--porcelain")
	if strings.Contains(out, filepath.Base(wt.Path)) || strings.Contains(out, "prunable") {
		t.Fatalf("reconcile left stale worktree metadata:\n%s", out)
	}
	record, err := store.Worktrees().Get(ctx, wt.ID)
	if err != nil || record.State != hostdata.WorktreeStateMissing {
		t.Fatalf("reconciled record = %+v, %v", record, err)
	}
}
