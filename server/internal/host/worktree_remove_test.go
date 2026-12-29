package host

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

type nopHostRemoveProviderFiles struct{}

func (nopHostRemoveProviderFiles) Materialize(
	context.Context, provider.Config, *provider.Plan, string,
) (provider.Materialization, error) {
	return provider.Materialization{}, nil
}

func hostRemoveGitEnv(t *testing.T) []string {
	t.Helper()
	home := t.TempDir()
	overrides := map[string]string{
		"HOME":                home,
		"USERPROFILE":         home,
		"GIT_CONFIG_NOSYSTEM": "1",
		"GIT_AUTHOR_NAME":     "iCode Test",
		"GIT_AUTHOR_EMAIL":    "test@icode.invalid",
		"GIT_COMMITTER_NAME":  "iCode Test",
		"GIT_COMMITTER_EMAIL": "test@icode.invalid",
		"GIT_TERMINAL_PROMPT": "0",
		"TZ":                  "UTC",
	}
	out := make([]string, 0, len(os.Environ())+len(overrides))
	for _, entry := range os.Environ() {
		name, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if _, skip := overrides[name]; skip {
			continue
		}
		out = append(out, entry)
	}
	for key, value := range overrides {
		out = append(out, key+"="+value)
	}
	return out
}

func hostRemoveGitRun(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = hostRemoveGitEnv(t)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func hostRemoveInitRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	hostRemoveGitRun(t, dir, "init")
	hostRemoveGitRun(t, dir, "symbolic-ref", "HEAD", "refs/heads/main")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	hostRemoveGitRun(t, dir, "add", "-A")
	hostRemoveGitRun(t, dir, "commit", "-m", "initial")
	return dir
}

func TestHostWorktreePreviewAndRemoveMissingWithSession(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner, err := execx.NewLocal(execx.Options{BaseEnv: hostRemoveGitEnv(t)})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := gitx.New(runner, gitx.Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	ws, err := workspace.New(workspace.Options{
		DataDir: dataDir, Store: store, Engine: engine, Runner: runner,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ws.Close() })
	sessionSvc, err := session.New(session.Options{
		DataDir: dataDir, Store: store, Worktrees: ws,
		ProviderFiles: nopHostRemoveProviderFiles{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sessionSvc.Close() })
	if err := sessionSvc.Start(ctx); err != nil {
		t.Fatal(err)
	}

	repoPath := hostRemoveInitRepo(t)
	repo, err := ws.AddRepository(ctx, workspace.AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	wt, err := ws.AddWorktree(ctx, workspace.AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	if err := store.Sessions().Insert(ctx, hostdata.Session{
		ID: "ses_stopped", WorktreeID: wt.ID, Title: "Worker", Kind: hostdata.SessionKindChat,
		Harness: "claude", State: hostdata.SessionStateExited, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(wt.Path); err != nil {
		t.Fatal(err)
	}
	if _, err := ws.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	record, err := store.Worktrees().Get(ctx, wt.ID)
	if err != nil || record.State != hostdata.WorktreeStateMissing {
		t.Fatalf("missing worktree = %+v, %v", record, err)
	}

	agent := &Agent{backend: serviceBackend{service: sessionSvc, workspace: ws}}
	previewResult, err := agent.handleRequest(ctx, protocol.MethodWorktreePreviewRemoval,
		mustJSON(t, protocol.WorktreeIDParams{WorktreeID: wt.ID}))
	if err != nil {
		t.Fatalf("preview missing worktree: %v", err)
	}
	preview := previewResult.(protocol.WorktreeRemovalPreview)
	if preview.PathExists || preview.DirtyFiles != 0 || preview.UnmergedCommits != 0 ||
		preview.SessionCount != 1 || preview.Branch != wt.Branch || !preview.BranchExists {
		t.Fatalf("missing preview = %+v", preview)
	}

	removeResult, err := agent.handleRequest(ctx, protocol.MethodWorktreeRemove,
		mustJSON(t, protocol.WorktreeRemoveParams{WorktreeID: wt.ID, RemoveSessions: true}))
	if err != nil {
		t.Fatalf("remove missing worktree: %v", err)
	}
	if result := removeResult.(protocol.RemoveWorktreeResult); result.WorktreeID != wt.ID {
		t.Fatalf("remove result = %+v", result)
	}
	if _, err := store.Sessions().Get(ctx, "ses_stopped"); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("session after removal = %v, want not found", err)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("worktree row after removal = %v, want not found", err)
	}
	if _, err := ws.GetRepository(ctx, repo.ID); err != nil {
		t.Fatalf("repository removed: %v", err)
	}
	branches, err := ws.ListBranches(ctx, repo.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	foundBranch := false
	for _, branch := range branches {
		if branch.Name == wt.Branch {
			foundBranch = true
		}
	}
	if !foundBranch {
		t.Fatalf("branch %q was deleted; branches = %+v", wt.Branch, branches)
	}
}

func TestHostWorktreeRemoveRequireMergedAndClean(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner, err := execx.NewLocal(execx.Options{BaseEnv: hostRemoveGitEnv(t)})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := gitx.New(runner, gitx.Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	ws, err := workspace.New(workspace.Options{
		DataDir: dataDir, Store: store, Engine: engine, Runner: runner,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ws.Close() })
	sessionSvc, err := session.New(session.Options{
		DataDir: dataDir, Store: store, Worktrees: ws,
		ProviderFiles: nopHostRemoveProviderFiles{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sessionSvc.Close() })
	if err := sessionSvc.Start(ctx); err != nil {
		t.Fatal(err)
	}
	repoPath := hostRemoveInitRepo(t)
	repo, err := ws.AddRepository(ctx, workspace.AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	wt, err := ws.AddWorktree(ctx, workspace.AddWorktreeRequest{
		RepoID: repo.ID, SuggestedBranch: "icode/auto",
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	if err := store.Sessions().Insert(ctx, hostdata.Session{
		ID: "ses_done", WorktreeID: wt.ID, Title: "Worker", Kind: hostdata.SessionKindChat,
		Harness: "claude", State: hostdata.SessionStateExited, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	agent := &Agent{backend: serviceBackend{service: sessionSvc, workspace: ws}}
	params := protocol.WorktreeRemoveParams{
		WorktreeID: wt.ID, DeleteBranch: true, RemoveSessions: true, RequireMergedAndClean: true,
	}

	// Untracked files block unattended cleanup.
	if err := os.WriteFile(filepath.Join(wt.Path, "dirty.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodWorktreeRemove, mustJSON(t, params)); err == nil ||
		rpcErrorCode(t, err) != protocol.ErrWorktreeDirty {
		t.Fatalf("dirty removal = %v, want %s", err, protocol.ErrWorktreeDirty)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); err != nil {
		t.Fatalf("dirty worktree was removed: %v", err)
	}
	if _, err := store.Sessions().Get(ctx, "ses_done"); err != nil {
		t.Fatalf("dirty cleanup removed the session: %v", err)
	}
	if err := os.Remove(filepath.Join(wt.Path, "dirty.txt")); err != nil {
		t.Fatal(err)
	}

	// Unmerged commits block unattended cleanup.
	hostRemoveGitRun(t, wt.Path, "commit", "--allow-empty", "-m", "worker change")
	if _, err := agent.handleRequest(ctx, protocol.MethodWorktreeRemove, mustJSON(t, params)); err == nil ||
		rpcErrorCode(t, err) != protocol.ErrWorktreeNotMerged {
		t.Fatalf("unmerged removal = %v, want %s", err, protocol.ErrWorktreeNotMerged)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); err != nil {
		t.Fatalf("unmerged worktree was removed: %v", err)
	}
	if _, err := store.Sessions().Get(ctx, "ses_done"); err != nil {
		t.Fatalf("unmerged cleanup removed the session: %v", err)
	}

	// A live session blocks unattended cleanup even after the merge.
	hostRemoveGitRun(t, repoPath, "merge", "--no-ff", "--no-edit", wt.Branch)
	if err := store.Sessions().Insert(ctx, hostdata.Session{
		ID: "ses_live", WorktreeID: wt.ID, Title: "Live", Kind: hostdata.SessionKindChat,
		Harness: "claude", State: hostdata.SessionStateLive, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodWorktreeRemove, mustJSON(t, params)); err == nil ||
		rpcErrorCode(t, err) != protocol.ErrWorktreeInUse {
		t.Fatalf("active-session removal = %v, want %s", err, protocol.ErrWorktreeInUse)
	}
	if _, err := store.Sessions().Get(ctx, "ses_live"); err != nil {
		t.Fatalf("live session was removed: %v", err)
	}
	if err := store.Sessions().Delete(ctx, "ses_live"); err != nil {
		t.Fatal(err)
	}

	result, err := agent.handleRequest(ctx, protocol.MethodWorktreeRemove, mustJSON(t, params))
	if err != nil {
		t.Fatalf("merged clean removal: %v", err)
	}
	if removed := result.(protocol.RemoveWorktreeResult); removed.WorktreeID != wt.ID || !removed.BranchDeleted {
		t.Fatalf("remove result = %+v", removed)
	}
	if _, err := store.Sessions().Get(ctx, "ses_done"); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("exited session after removal = %v, want not found", err)
	}
	if _, err := store.Worktrees().Get(ctx, wt.ID); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("worktree row after removal = %v, want not found", err)
	}
	branches, err := ws.ListBranches(ctx, repo.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, branch := range branches {
		if branch.Name == wt.Branch {
			t.Fatalf("merged branch %q was not deleted", wt.Branch)
		}
	}
}

func TestHostClosePrunesStaleWorktreeMetadata(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner, err := execx.NewLocal(execx.Options{BaseEnv: hostRemoveGitEnv(t)})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := gitx.New(runner, gitx.Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	ws, err := workspace.New(workspace.Options{
		DataDir: dataDir, Store: store, Engine: engine, Runner: runner,
	})
	if err != nil {
		t.Fatal(err)
	}
	repoPath := hostRemoveInitRepo(t)
	repo, err := ws.AddRepository(ctx, workspace.AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	wt, err := ws.AddWorktree(ctx, workspace.AddWorktreeRequest{RepoID: repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(wt.Path); err != nil {
		t.Fatal(err)
	}
	if out := hostRemoveGitRun(t, repoPath, "worktree", "list", "--porcelain"); !strings.Contains(out, "prunable") {
		t.Fatalf("expected prunable entry:\n%s", out)
	}
	agent := &Agent{workspace: ws, ops: newOperationRegistry(), logger: slog.New(slog.DiscardHandler)}
	if err := agent.Close(); err != nil {
		t.Fatalf("Agent.Close: %v", err)
	}
	out := hostRemoveGitRun(t, repoPath, "worktree", "list", "--porcelain")
	if strings.Contains(out, "prunable") || strings.Contains(out, wt.Path) {
		t.Fatalf("host teardown left stale worktree metadata:\n%s", out)
	}
}
