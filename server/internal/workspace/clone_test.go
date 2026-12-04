package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestCloneRepositoryRegistersCommittedCheckout(t *testing.T) {
	service, _ := newTestService(t)
	source := initRepo(t)
	parent := t.TempDir()
	var phases []string

	result, err := service.CloneRepository(context.Background(), CloneRequest{
		URL: source, Parent: parent, Name: "copy",
	}, func(progress CloneProgress) {
		phases = append(phases, progress.Phase)
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Unborn || result.Repository == nil {
		t.Fatalf("result=%+v", result)
	}
	if result.Destination != filepath.Join(parent, "copy") {
		t.Fatalf("destination=%q", result.Destination)
	}
	if result.Repository.DefaultBranch != "main" {
		t.Fatalf("default branch=%q", result.Repository.DefaultBranch)
	}
	if len(phases) == 0 {
		t.Fatal("clone reported no progress")
	}
	repos, err := service.ListRepositories(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 1 || repos[0].Path != result.Destination {
		t.Fatalf("repositories=%+v", repos)
	}
}

func TestCloneEmptyRepositoryReturnsUnborn(t *testing.T) {
	service, _ := newTestService(t)
	source := filepath.Join(t.TempDir(), "empty.git")
	requireGit(t)
	cmd := gitCommand(t, t.TempDir(), "init", "--bare", source)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare: %v\n%s", err, out)
	}
	parent := t.TempDir()

	result, err := service.CloneRepository(context.Background(), CloneRequest{
		URL: source, Parent: parent, Name: "empty",
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !result.Unborn || result.Repository != nil {
		t.Fatalf("result=%+v", result)
	}
	repos, err := service.ListRepositories(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(repos) != 0 {
		t.Fatalf("unborn clone was registered: %+v", repos)
	}
}

func TestCloneRepositoryValidation(t *testing.T) {
	service, _ := newTestService(t)
	source := initRepo(t)
	parent := t.TempDir()

	if _, err := service.CloneRepository(context.Background(), CloneRequest{
		URL: source, Parent: parent, Name: "..",
	}, nil); !errors.Is(err, ErrCloneInvalidName) {
		t.Fatalf("invalid name: %v", err)
	}
	if err := os.Mkdir(filepath.Join(parent, "exists"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := service.CloneRepository(context.Background(), CloneRequest{
		URL: source, Parent: parent, Name: "exists",
	}, nil); !errors.Is(err, ErrCloneDestinationExists) {
		t.Fatalf("existing destination: %v", err)
	}
	if _, err := service.CloneRepository(context.Background(), CloneRequest{
		URL: source, Parent: parent, Name: "auth", Auth: &CloneAuth{Kind: "https"},
	}, nil); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("auth without a provider: %v", err)
	}
}
