package workspace

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func waitForPreparation(t *testing.T, service *Service, repoID string) Repository {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		repo, err := service.PreparationStatus(context.Background(), repoID)
		if err != nil {
			t.Fatal(err)
		}
		if repo.Preparation == nil || repo.Preparation.State != "preparing" {
			return repo
		}
		if time.Now().After(deadline) {
			t.Fatalf("preparation did not finish: %+v", repo.Preparation)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestPrepareGitlessFolderCreatesFirstCommit(t *testing.T) {
	service, store := newTestService(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "node_modules", "dep"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node_modules", "dep", "index.js"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	repo, err := service.PrepareRepository(context.Background(), PreparationRequest{
		Path:     dir,
		Identity: &IdentityInput{Name: "iCode Test", Email: "test@icode.invalid"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if repo.Preparation == nil || repo.Preparation.State != "preparing" {
		t.Fatalf("preparation=%+v", repo.Preparation)
	}
	worktrees, err := store.Worktrees().ListByRepo(context.Background(), repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(worktrees) != 1 || worktrees[0].State != hostdata.WorktreeStateCreating {
		t.Fatalf("worktrees=%+v", worktrees)
	}

	ready := waitForPreparation(t, service, repo.ID)
	if ready.Preparation == nil || ready.Preparation.State != "ready" {
		t.Fatalf("preparation=%+v", ready.Preparation)
	}
	worktrees, err = store.Worktrees().ListByRepo(context.Background(), repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(worktrees) != 1 || worktrees[0].State != hostdata.WorktreeStateReady {
		t.Fatalf("worktrees=%+v", worktrees)
	}
	if worktrees[0].BaseOID == "" || worktrees[0].Branch == "" {
		t.Fatalf("primary worktree not finalized: %+v", worktrees[0])
	}
	if ready.DefaultBranch != worktrees[0].Branch {
		t.Fatalf("default branch=%q worktree branch=%q", ready.DefaultBranch, worktrees[0].Branch)
	}

	cmd := exec.Command("git", "-C", dir, "ls-files")
	cmd.Env = testEnv(t)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git ls-files: %v\n%s", err, out)
	}
	tracked := string(out)
	if !strings.Contains(tracked, "README.md") || !strings.Contains(tracked, ".gitignore") {
		t.Fatalf("tracked=%q", tracked)
	}
	if strings.Contains(tracked, "node_modules") {
		t.Fatalf("node_modules was committed: %q", tracked)
	}
	ignore, err := os.ReadFile(filepath.Join(dir, ".gitignore"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(ignore), "node_modules/") {
		t.Fatalf(".gitignore=%q", ignore)
	}

	again, err := service.PrepareRepository(context.Background(), PreparationRequest{Path: dir})
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != repo.ID {
		t.Fatalf("duplicate registration: %s != %s", again.ID, repo.ID)
	}
}

func TestPrepareUnbornRepository(t *testing.T) {
	service, _ := newTestService(t)
	dir := t.TempDir()
	gitRun(t, dir, "init")
	gitRun(t, dir, "symbolic-ref", "HEAD", "refs/heads/main")

	repo, err := service.PrepareRepository(context.Background(), PreparationRequest{
		Path:     dir,
		Identity: &IdentityInput{Name: "iCode Test", Email: "test@icode.invalid"},
	})
	if err != nil {
		t.Fatal(err)
	}
	ready := waitForPreparation(t, service, repo.ID)
	if ready.Preparation == nil || ready.Preparation.State != "ready" {
		t.Fatalf("preparation=%+v", ready.Preparation)
	}
	if ready.DefaultBranch != "main" {
		t.Fatalf("default branch=%q", ready.DefaultBranch)
	}
	if head := gitRun(t, dir, "rev-parse", "HEAD"); head == "" {
		t.Fatal("first commit missing")
	}
}

func TestPrepareExistingRepositoryRegistersDirectly(t *testing.T) {
	service, store := newTestService(t)
	repoPath := initRepo(t)

	repo, err := service.PrepareRepository(context.Background(), PreparationRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	if repo.Preparation != nil {
		t.Fatalf("existing repository should be ready: %+v", repo.Preparation)
	}
	repos, err := store.Repositories().List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 1 {
		t.Fatalf("repositories=%d", len(repos))
	}
}

func TestPrepareRequiresIdentityAndRejectsParent(t *testing.T) {
	service, _ := newTestService(t)
	gitless := t.TempDir()
	if _, err := service.PrepareRepository(context.Background(), PreparationRequest{Path: gitless}); !errors.Is(err, ErrGitIdentityMissing) {
		t.Fatalf("missing identity: %v", err)
	}

	parent := t.TempDir()
	child := filepath.Join(parent, "child")
	if err := os.Mkdir(child, 0o755); err != nil {
		t.Fatal(err)
	}
	gitRun(t, child, "init")
	if _, err := service.PrepareRepository(context.Background(), PreparationRequest{Path: parent}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("parent folder: %v", err)
	}
}
