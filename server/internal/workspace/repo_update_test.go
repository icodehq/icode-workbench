package workspace

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func stringPtr(value string) *string { return &value }

func TestUpdateRepositoryUpdatesNameDefaultBranchAndPublishesEvent(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repoPath := initRepo(t)
	gitRun(t, repoPath, "branch", "feature")
	gitRun(t, repoPath, "update-ref", "refs/remotes/origin/release", "HEAD")
	repo, err := service.AddRepository(ctx, AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	subscription := service.Subscribe(16)
	defer subscription.Close()

	updated, err := service.UpdateRepository(ctx, repo.ID, UpdateRepositoryRequest{
		Name: stringPtr("  renamed  "), DefaultBranch: stringPtr("  feature  "),
	})
	if err != nil {
		t.Fatalf("UpdateRepository: %v", err)
	}
	if updated.Name != "renamed" || updated.DefaultBranch != "feature" {
		t.Fatalf("updated repository = %+v", updated)
	}
	event := nextWorkspaceEvent(t, subscription)
	if event.Kind != EventRepoChanged || event.RepoID != repo.ID {
		t.Fatalf("event = %+v", event)
	}

	stored, err := store.Repositories().Get(ctx, repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Name != "renamed" || stored.DefaultBranch != "feature" {
		t.Fatalf("stored repository = %+v", stored)
	}
	worktrees, err := store.Worktrees().ListByRepo(ctx, repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(worktrees) != 1 || worktrees[0].BaseRef != "main" || worktrees[0].Branch != "main" {
		t.Fatalf("existing worktrees changed: %+v", worktrees)
	}

	// Name-only update preserves the default branch.
	updated, err = service.UpdateRepository(ctx, repo.ID, UpdateRepositoryRequest{Name: stringPtr("renamed-again")})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Name != "renamed-again" || updated.DefaultBranch != "feature" {
		t.Fatalf("name-only update = %+v", updated)
	}
	event = nextWorkspaceEvent(t, subscription)
	if event.Kind != EventRepoChanged || event.RepoID != repo.ID {
		t.Fatalf("name-only event = %+v", event)
	}

	// Default-branch-only update accepts remote-tracking refs by short name or
	// by branch name with the remote prefix stripped.
	for _, branch := range []string{"origin/release", "release"} {
		updated, err = service.UpdateRepository(ctx, repo.ID, UpdateRepositoryRequest{
			DefaultBranch: stringPtr(branch),
		})
		if err != nil {
			t.Fatalf("default branch %q: %v", branch, err)
		}
		if updated.Name != "renamed-again" || updated.DefaultBranch != branch {
			t.Fatalf("default-branch-only update = %+v", updated)
		}
		event = nextWorkspaceEvent(t, subscription)
		if event.Kind != EventRepoChanged || event.RepoID != repo.ID {
			t.Fatalf("default-branch event = %+v", event)
		}
	}
}

func TestUpdateRepositoryRejectsInvalidInput(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repoPath := initRepo(t)
	repo, err := service.AddRepository(ctx, AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		req  UpdateRepositoryRequest
		want error
	}{
		{"empty request", UpdateRepositoryRequest{}, ErrInvalidRequest},
		{"empty name", UpdateRepositoryRequest{Name: stringPtr("   ")}, ErrInvalidRequest},
		{"long name", UpdateRepositoryRequest{Name: stringPtr(strings.Repeat("a", 121))}, ErrInvalidRequest},
		{"empty default branch", UpdateRepositoryRequest{DefaultBranch: stringPtr("   ")}, ErrInvalidRequest},
		{"missing branch", UpdateRepositoryRequest{DefaultBranch: stringPtr("missing")}, ErrBranchNotFound},
		{"invalid branch format", UpdateRepositoryRequest{DefaultBranch: stringPtr("bad..name")}, ErrInvalidRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := service.UpdateRepository(ctx, repo.ID, tc.req); !errors.Is(err, tc.want) {
				t.Fatalf("UpdateRepository = %v, want %v", err, tc.want)
			}
		})
	}

	if _, err := service.UpdateRepository(ctx, "repo_missing", UpdateRepositoryRequest{
		DefaultBranch: stringPtr("main"),
	}); !errors.Is(err, ErrRepoNotFound) {
		t.Fatalf("missing repository = %v, want ErrRepoNotFound", err)
	}

	current, err := service.GetRepository(ctx, repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.Name != repo.Name || current.DefaultBranch != "main" {
		t.Fatalf("failed updates changed repository: %+v", current)
	}
}

func TestUpdateRepositoryNameOnlySkipsDefaultBranchValidation(t *testing.T) {
	service, store := newTestService(t)
	ctx := context.Background()
	repoPath := initRepo(t)
	repo, err := service.AddRepository(ctx, AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	// Older repositories can carry a default branch that no longer exists.
	if err := store.Repositories().UpdateDefaultBranch(ctx, repo.ID, "gone", testNow); err != nil {
		t.Fatal(err)
	}
	updated, err := service.UpdateRepository(ctx, repo.ID, UpdateRepositoryRequest{
		Name: stringPtr("renamed"),
	})
	if err != nil {
		t.Fatalf("name-only update: %v", err)
	}
	if updated.Name != "renamed" || updated.DefaultBranch != "gone" {
		t.Fatalf("updated = %+v", updated)
	}
	stored, err := store.Repositories().Get(ctx, repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Name != "renamed" || stored.DefaultBranch != "gone" {
		t.Fatalf("stored = %+v", stored)
	}
}
