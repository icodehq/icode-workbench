package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func addTestRepo(t *testing.T, service *Service) (Repository, string) {
	t.Helper()
	repoPath := initRepo(t)
	view, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	return view, repoPath
}

func TestAddWorktree(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)
	baseOID := headOID(t, repoPath)

	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatalf("AddWorktree: %v", err)
	}
	if wt.Kind != hostdata.WorktreeKindManaged || wt.State != hostdata.WorktreeStateReady ||
		wt.BaseRef != "main" || wt.BaseOID != baseOID || !strings.HasPrefix(wt.Branch, "icode/wt_") {
		t.Fatalf("worktree = %+v", wt)
	}
	record, err := store.Worktrees().Get(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if record.Path != filepath.Join(service.opts.WorktreeRoot, repo.ID, wt.ID) {
		t.Fatalf("path = %q", record.Path)
	}
	if _, err := os.Stat(record.Path); err != nil {
		t.Fatal(err)
	}
	target, err := service.ResolveForSession(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if target.ID != wt.ID || target.Path != record.Path {
		t.Fatalf("target = %+v", target)
	}
	gitRun(t, repoPath, "worktree", "list")
}

func TestAddWorktreeRejectsBranchAndBase(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	if _, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID, Branch: "main"}); !errors.Is(err, ErrBranchExists) {
		t.Fatalf("existing branch = %v, want ErrBranchExists", err)
	}
	if _, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID, BaseRef: "missing"}); !errors.Is(err, ErrBranchNotFound) {
		t.Fatalf("missing base = %v, want ErrBranchNotFound", err)
	}
	if _, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: "repo_missing"}); !errors.Is(err, ErrRepoNotFound) {
		t.Fatalf("missing repo = %v, want ErrRepoNotFound", err)
	}
}

func TestPreviewAndRemoveWorktree(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	preview, err := service.PreviewRemoval(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !preview.PathExists || preview.DirtyFiles != 0 || preview.UnmergedCommits != 0 ||
		!preview.BranchExists || preview.Branch != wt.Branch {
		t.Fatalf("preview = %+v", preview)
	}

	if err := os.WriteFile(filepath.Join(wt.Path, "dirty.txt"), []byte("dirty"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, wt.Path, "commit", "--allow-empty", "-m", "work")
	preview, err = service.PreviewRemoval(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !preview.PathExists || preview.DirtyFiles != 1 || !preview.DirtyExact ||
		preview.UnmergedCommits != 1 || !preview.BranchExists {
		t.Fatalf("preview after change = %+v", preview)
	}

	if _, err := service.RemoveWorktree(ctx, wt.ID, true); err != nil {
		t.Fatalf("RemoveWorktree: %v", err)
	}
	if _, err := os.Stat(wt.Path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("worktree path still exists: %v", err)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("worktree row = %v, want not found", err)
	}
	if _, err := store.Repositories().Get(ctx, repo.ID); err != nil {
		t.Fatalf("repository removed: %v", err)
	}
	if _, err := service.ListBranches(ctx, repo.ID); err != nil {
		t.Fatal(err)
	}
}

func TestRemoveWorktreeRejectsPrimaryAndSessions(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	worktrees, err := service.ListWorktrees(ctx, repo.ID)
	if err != nil || len(worktrees) != 1 {
		t.Fatalf("worktrees = %+v, %v", worktrees, err)
	}
	primary := worktrees[0]
	if _, err := service.PreviewRemoval(ctx, primary.ID); !errors.Is(err, ErrWorktreePrimary) {
		t.Fatalf("preview primary = %v, want ErrWorktreePrimary", err)
	}
	if _, err := service.RemoveWorktree(ctx, primary.ID, false); !errors.Is(err, ErrWorktreePrimary) {
		t.Fatalf("remove primary = %v, want ErrWorktreePrimary", err)
	}

	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	session := hostdata.Session{
		ID: "ses_test", WorktreeID: wt.ID, Title: "test", Harness: "claude",
		ProviderID: "prov_test", State: hostdata.SessionStateStarting,
		IncarnationID: "inc_test", CreatedAt: testNow, UpdatedAt: testNow,
	}
	if err := store.Sessions().Insert(ctx, session); err != nil {
		t.Fatal(err)
	}
	if _, err := service.RemoveWorktree(ctx, wt.ID, false); !errors.Is(err, ErrWorktreeHasSessions) {
		t.Fatalf("remove with session = %v, want ErrWorktreeHasSessions", err)
	}
	got, err := store.Worktrees().Get(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != hostdata.WorktreeStateReady {
		t.Fatalf("state after refused removal = %q", got.State)
	}
	if err := store.Sessions().Delete(ctx, session.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.RemoveWorktree(ctx, wt.ID, false); err != nil {
		t.Fatalf("remove after session delete: %v", err)
	}
}

func TestRemoveLockedWorktreeRestoresState(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	gitRun(t, repoPath, "worktree", "lock", wt.Path)
	if _, err := service.RemoveWorktree(ctx, wt.ID, false); !errors.Is(err, ErrWorktreeLocked) {
		t.Fatalf("locked remove = %v, want ErrWorktreeLocked", err)
	}
	got, err := store.Worktrees().Get(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != hostdata.WorktreeStateReady {
		t.Fatalf("state after locked remove = %q", got.State)
	}
	gitRun(t, repoPath, "worktree", "unlock", wt.Path)
	if _, err := service.RemoveWorktree(ctx, wt.ID, false); err != nil {
		t.Fatalf("unlocked remove: %v", err)
	}
}

func TestRemoveRejectsPathOutsideManagedRoot(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	outside := t.TempDir()
	record := hostdata.Worktree{
		ID: "wt_outside", RepoID: repo.ID, Kind: hostdata.WorktreeKindManaged,
		Path: outside, PathKey: hostdata.PathKey(outside), Branch: "icode/outside",
		BaseRef: "main", BaseOID: "0123456789abcdef0123456789abcdef01234567",
		State: hostdata.WorktreeStateReady, CreatedAt: testNow, UpdatedAt: testNow,
	}
	if err := store.Worktrees().Insert(ctx, record); err != nil {
		t.Fatal(err)
	}
	if _, err := service.RemoveWorktree(ctx, record.ID, false); !errors.Is(err, ErrWorktreeInconsistent) {
		t.Fatalf("outside path = %v, want ErrWorktreeInconsistent", err)
	}
}

func TestSessionCreateAndWorktreeRemoveRace(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	session := hostdata.Session{
		ID: "ses_race", WorktreeID: wt.ID, Title: "race", Harness: "claude",
		ProviderID: "prov_test", State: hostdata.SessionStateStarting,
		IncarnationID: "inc_race", CreatedAt: testNow, UpdatedAt: testNow,
	}
	start := make(chan struct{})
	var wg sync.WaitGroup
	var sessionErr, removeErr error
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		sessionErr = store.WithTx(ctx, func(tx *hostdata.Tx) error {
			_, err := tx.CreateSessionIfWorktreeReady(ctx, session)
			return err
		})
	}()
	go func() {
		defer wg.Done()
		<-start
		_, removeErr = service.RemoveWorktree(ctx, wt.ID, false)
	}()
	close(start)
	wg.Wait()
	if (sessionErr == nil) == (removeErr == nil) {
		t.Fatalf("sessionErr = %v, removeErr = %v; exactly one must succeed", sessionErr, removeErr)
	}
	if sessionErr == nil {
		if _, err := store.Worktrees().Get(ctx, wt.ID); err != nil {
			t.Fatalf("worktree missing after session won: %v", err)
		}
	} else {
		if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
			t.Fatalf("worktree row after remove won = %v", err)
		}
	}
}

func TestReconcileMissingAndInterruptedWorktrees(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(wt.Path); err != nil {
		t.Fatal(err)
	}
	warnings, err := service.Reconcile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(warnings) == 0 {
		t.Fatal("expected warnings")
	}
	got, err := store.Worktrees().Get(ctx, wt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != hostdata.WorktreeStateMissing {
		t.Fatalf("state = %q, want missing", got.State)
	}

	// Recreate a worktree, mark it removing, then delete its path. Reconcile
	// must finish the interrupted removal.
	wt2, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	var previous hostdata.Worktree
	if err := store.WithTx(ctx, func(tx *hostdata.Tx) error {
		var err error
		previous, err = tx.BeginWorktreeRemoval(ctx, wt2.ID, testNow)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	_ = previous
	if err := os.RemoveAll(wt2.Path); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Worktrees().Get(ctx, wt2.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("removing worktree row = %v, want not found", err)
	}
}

func TestReconcilePrimaryDetachedAndRepair(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, repoPath := addTestRepo(t, service)
	worktrees, err := service.ListWorktrees(ctx, repo.ID)
	if err != nil || len(worktrees) != 1 {
		t.Fatalf("worktrees = %+v, %v", worktrees, err)
	}
	primary := worktrees[0]
	gitRun(t, repoPath, "checkout", "--detach", "HEAD")
	if _, err := service.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	got, err := store.Worktrees().Get(ctx, primary.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != hostdata.WorktreeStateInconsistent || got.Branch != "" {
		t.Fatalf("detached primary = %+v", got)
	}
	gitRun(t, repoPath, "checkout", "main")
	if _, err := service.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	got, err = store.Worktrees().Get(ctx, primary.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != hostdata.WorktreeStateReady || got.Branch != "main" {
		t.Fatalf("reattached primary = %+v", got)
	}

	if err := store.Worktrees().Delete(ctx, primary.ID); err != nil {
		t.Fatal(err)
	}
	warnings, err := service.Reconcile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	records, err := store.Worktrees().ListByRepo(ctx, repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 || records[0].Kind != hostdata.WorktreeKindPrimary {
		t.Fatalf("repaired primary = %+v, warnings = %v", records, warnings)
	}
}

func TestReconcileOrphanWarnsOnly(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	_, repoPath := addTestRepo(t, service)
	orphan := filepath.Join(t.TempDir(), "orphan")
	gitRun(t, repoPath, "worktree", "add", "-b", "orphan", orphan)
	warnings, err := service.Reconcile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, warning := range warnings {
		if strings.Contains(warning, "unmanaged worktree") {
			found = true
		}
	}
	if !found {
		t.Fatalf("warnings = %v", warnings)
	}
}

func TestReconcileDropsCreatingRowWithMissingPath(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	record := hostdata.Worktree{
		ID: "wt_creating", RepoID: repo.ID, Kind: hostdata.WorktreeKindManaged,
		Path: filepath.Join(t.TempDir(), "missing"), Branch: "icode/creating",
		BaseRef: "main", BaseOID: "0123456789abcdef0123456789abcdef01234567",
		State: hostdata.WorktreeStateCreating, CreatedAt: testNow, UpdatedAt: testNow,
	}
	record.PathKey = hostdata.PathKey(record.Path)
	if err := store.Worktrees().Insert(ctx, record); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Worktrees().Get(ctx, record.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("creating row = %v, want not found", err)
	}
}

func TestWorkspaceEvents(t *testing.T) {
	service, _ := newTestService(t)
	subscription := service.Subscribe(16)
	defer subscription.Close()
	ctx := context.Background()
	repoPath := initRepo(t)
	repo, err := service.AddRepository(ctx, AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	event := nextWorkspaceEvent(t, subscription)
	if event.Kind != EventRepoChanged || event.RepoID != repo.ID {
		t.Fatalf("repo event = %+v", event)
	}
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	event = nextWorkspaceEvent(t, subscription)
	if event.Kind != EventWorktreeChanged || event.WorktreeID != wt.ID {
		t.Fatalf("worktree event = %+v", event)
	}
	if _, err := service.RemoveWorktree(ctx, wt.ID, false); err != nil {
		t.Fatal(err)
	}
	event = nextWorkspaceEvent(t, subscription)
	if event.Kind != EventWorktreeRemoved || event.RemovedID != wt.ID {
		t.Fatalf("removed event = %+v", event)
	}
}

func nextWorkspaceEvent(t *testing.T, subscription *Subscription) Event {
	t.Helper()
	select {
	case event := <-subscription.Events:
		return event
	case <-time.After(2 * time.Second):
		t.Fatal("workspace event not received")
		return Event{}
	}
}

func TestRemoveWorktreeWithoutDeleteBranch(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repo, _ := addTestRepo(t, service)
	wt, err := service.AddWorktree(ctx, AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.RemoveWorktree(ctx, wt.ID, false); err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, branch := range branches {
		if branch.Name == wt.Branch {
			found = true
		}
	}
	if !found {
		t.Fatalf("branch %q was deleted; branches = %+v", wt.Branch, branches)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("worktree row = %v", err)
	}
}
