package gitx

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestClonePushFetchPull(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	first := commitAll(t, dir, "base")

	originParent := t.TempDir()
	gitRun(t, originParent, "init", "--bare", "origin.git")
	origin := filepath.Join(originParent, "origin.git")
	gitRun(t, dir, "remote", "add", "origin", origin)
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	pushed, err := wt.PushTo(ctx, PushToInput{Remote: "origin", RemoteBranch: "main"})
	if err != nil {
		t.Fatalf("PushTo: %v", err)
	}
	if pushed.Upstream != "origin/main" {
		t.Fatalf("pushTo = %+v", pushed)
	}
	if got := gitRun(t, origin, "rev-parse", "refs/heads/main"); got != first {
		t.Fatalf("remote main = %q, want %q", got, first)
	}
	gitRun(t, origin, "symbolic-ref", "HEAD", "refs/heads/main")

	writeFile(t, dir, "a.txt", "two\n")
	second := commitAll(t, dir, "second")
	if _, err := wt.Push(ctx, PushOptions{}); err != nil {
		t.Fatalf("Push: %v", err)
	}

	clone, err := engine.Clone(ctx, CloneInput{URL: origin, Parent: t.TempDir(), Name: "cloned"}, nil)
	if err != nil {
		t.Fatalf("Clone: %v", err)
	}
	cloneHead, err := clone.Worktree.Head(ctx)
	if err != nil || cloneHead.OID != second {
		t.Fatalf("clone head = %+v, %v", cloneHead, err)
	}

	writeFile(t, clone.Destination, "b.txt", "b\n")
	third := commitAll(t, clone.Destination, "from clone")
	if _, err := clone.Worktree.Push(ctx, PushOptions{}); err != nil {
		t.Fatalf("clone Push: %v", err)
	}

	if err := wt.Repository().Fetch(ctx, FetchInput{Name: "origin"}, nil); err != nil {
		t.Fatalf("Fetch: %v", err)
	}
	if got := gitRun(t, dir, "rev-parse", "refs/remotes/origin/main"); got != third {
		t.Fatalf("origin/main = %q, want %q", got, third)
	}
	pulled, err := wt.Pull(ctx, PullOptions{})
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	if pulled.Upstream != "origin/main" {
		t.Fatalf("pull = %+v", pulled)
	}
	head, err := wt.Head(ctx)
	if err != nil || head.OID != third {
		t.Fatalf("head after pull = %+v, %v", head, err)
	}
}

func TestRemoteMutationsAndTrackingFetch(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")
	gitRun(t, dir, "remote", "add", "origin", filepath.Join(t.TempDir(), "does-not-matter.git"))
	wt := openWorktree(t, engine, dir)
	repo := wt.Repository()
	ctx := context.Background()

	originParent := t.TempDir()
	gitRun(t, originParent, "init", "--bare", "origin.git")
	origin := filepath.Join(originParent, "origin.git")
	gitRun(t, dir, "remote", "set-url", "origin", origin)
	gitRun(t, dir, "push", "-u", "origin", "main")

	if err := repo.FetchTrackingRef(ctx, TrackingFetchInput{Remote: "origin", Branch: "main"}); err != nil {
		t.Fatalf("FetchTrackingRef: %v", err)
	}
	if _, err := repo.ResolveRef(ctx, "refs/remotes/origin/main"); err != nil {
		t.Fatalf("tracking ref missing: %v", err)
	}
	if err := repo.SetUpstream(ctx, "main", "refs/remotes/origin/main"); err != nil {
		t.Fatalf("SetUpstream: %v", err)
	}
	if upstream, err := wt.Upstream(ctx); err != nil || upstream != "origin/main" {
		t.Fatalf("Upstream = %q, %v", upstream, err)
	}

	if err := repo.AddRemote(ctx, RemoteInput{Name: "backup", URL: origin}); err != nil {
		t.Fatalf("AddRemote: %v", err)
	}
	if err := repo.SetRemoteURL(ctx, RemoteInput{Name: "backup", URL: origin + "2"}); err != nil {
		t.Fatalf("SetRemoteURL: %v", err)
	}
	remotes, err := repo.Remotes(ctx)
	if err != nil {
		t.Fatalf("Remotes: %v", err)
	}
	if len(remotes) != 2 {
		t.Fatalf("remotes = %+v", remotes)
	}
	if err := repo.RemoveRemote(ctx, "backup"); err != nil {
		t.Fatalf("RemoveRemote: %v", err)
	}
	if err := repo.AddRemote(ctx, RemoteInput{Name: "-bad", URL: origin}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("invalid remote err = %v", err)
	}

	if err := repo.CreateBranch(ctx, "feature", gitRun(t, dir, "rev-parse", "HEAD")); err != nil {
		t.Fatalf("CreateBranch: %v", err)
	}
	if err := repo.DeleteBranch(ctx, "feature", true); err != nil {
		t.Fatalf("DeleteBranch: %v", err)
	}
	if _, err := repo.ResolveRef(ctx, "refs/heads/feature"); !errors.Is(err, ErrRefNotFound) {
		t.Fatalf("deleted branch err = %v", err)
	}
}
