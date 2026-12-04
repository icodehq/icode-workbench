package workspace

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func TestRemoveRepositoryKeepsFiles(t *testing.T) {
	service, store := newTestService(t)
	repoPath := initRepo(t)
	repo, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.RemoveRepository(context.Background(), repo.ID); err != nil {
		t.Fatal(err)
	}
	repos, err := store.Repositories().List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 0 {
		t.Fatalf("repositories = %+v", repos)
	}
	worktrees, err := store.Worktrees().ListAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(worktrees) != 0 {
		t.Fatalf("worktrees = %+v", worktrees)
	}
	if _, err := os.Stat(repoPath); err != nil {
		t.Fatalf("checkout was deleted: %v", err)
	}
}

func TestRemoveRepositoryRefusesSessions(t *testing.T) {
	service, store := newTestService(t)
	repoPath := initRepo(t)
	repo, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	worktrees, err := store.Worktrees().ListByRepo(context.Background(), repo.ID)
	if err != nil || len(worktrees) != 1 {
		t.Fatalf("worktrees = %+v err=%v", worktrees, err)
	}
	now := time.Now().UTC()
	if err := store.Sessions().Insert(context.Background(), hostdata.Session{
		ID: "ses_remove", WorktreeID: worktrees[0].ID, Title: "session",
		Harness: "claude", ProviderID: "prv_1", State: hostdata.SessionStateExited,
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := service.RemoveRepository(context.Background(), repo.ID); !errors.Is(err, ErrRepoHasSessions) {
		t.Fatalf("remove with session: %v", err)
	}
}
