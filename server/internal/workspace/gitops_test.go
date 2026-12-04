package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

func gitTestWorktree(t *testing.T) (*Service, string, string) {
	t.Helper()
	service, store := newTestService(t)
	repoPath := initRepo(t)
	view, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatalf("AddRepository: %v", err)
	}
	worktrees, err := store.Worktrees().ListByRepo(context.Background(), view.ID)
	if err != nil || len(worktrees) == 0 {
		t.Fatalf("worktrees = %+v, err = %v", worktrees, err)
	}
	return service, worktrees[0].ID, repoPath
}

func TestGitStageCommitAndReset(t *testing.T) {
	service, worktreeID, repoPath := gitTestWorktree(t)
	ctx := context.Background()
	base := headOID(t, repoPath)
	if err := os.WriteFile(filepath.Join(repoPath, "README.md"), []byte("changed\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	status, err := service.GitStatus(ctx, worktreeID, false)
	if err != nil {
		t.Fatalf("GitStatus: %v", err)
	}
	var target gitx.PathTarget
	for _, entry := range status.Entries {
		if entry.Path == "README.md" && entry.Area == gitx.AreaUnstaged {
			target = gitx.PathTarget{Path: entry.Path, Area: entry.Area, Status: entry.Status}
		}
	}
	if target.Path == "" {
		t.Fatalf("README.md not in status: %+v", status.Entries)
	}
	batch, err := service.GitSetPathsStaged(ctx, worktreeID, []gitx.PathTarget{target}, true)
	if err != nil || batch.Applied != 1 {
		t.Fatalf("GitSetPathsStaged = %+v, err = %v", batch, err)
	}

	commit, err := service.GitCommit(ctx, worktreeID, "web commit", gitx.CommitOptions{})
	if err != nil {
		t.Fatalf("GitCommit: %v", err)
	}
	if commit.Subject != "web commit" || commit.OID == base {
		t.Fatalf("commit = %+v, base = %s", commit, base)
	}
	state, err := service.GitOperationState(ctx, worktreeID)
	if err != nil || state != gitx.OperationNone {
		t.Fatalf("operation = %q, err = %v", state, err)
	}

	reset, err := service.GitReset(ctx, worktreeID, base, "soft")
	if err != nil {
		t.Fatalf("GitReset: %v", err)
	}
	if reset.OID != base {
		t.Fatalf("reset OID = %s, want %s", reset.OID, base)
	}
}

func TestGitDiscardPaths(t *testing.T) {
	service, worktreeID, repoPath := gitTestWorktree(t)
	ctx := context.Background()
	if err := os.WriteFile(filepath.Join(repoPath, "README.md"), []byte("discard me\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	status, err := service.GitStatus(ctx, worktreeID, false)
	if err != nil {
		t.Fatalf("GitStatus: %v", err)
	}
	var targets []gitx.PathTarget
	for _, entry := range status.Entries {
		if entry.Path == "README.md" {
			targets = append(targets, gitx.PathTarget{Path: entry.Path, Area: entry.Area, Status: entry.Status})
		}
	}
	batch, err := service.GitDiscardPaths(ctx, worktreeID, targets, status.Revision)
	if err != nil || batch.Applied == 0 {
		t.Fatalf("GitDiscardPaths = %+v, err = %v", batch, err)
	}
	data, err := os.ReadFile(filepath.Join(repoPath, "README.md"))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "hello\n" {
		t.Fatalf("README.md = %q", data)
	}
}
