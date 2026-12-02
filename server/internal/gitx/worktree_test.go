package gitx

import (
	"context"
	"path/filepath"
	"testing"
)

func TestWorktreeLifecycle(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	base := commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	path := filepath.Join(t.TempDir(), "wt with space")
	newWT, err := wt.Repository().AddWorktree(ctx, AddWorktreeInput{
		Path: path, Branch: "icode/test", BaseOID: base, NewBranch: true,
	})
	if err != nil {
		t.Fatalf("AddWorktree: %v", err)
	}
	head, err := newWT.Head(ctx)
	if err != nil {
		t.Fatalf("new worktree Head: %v", err)
	}
	if head.OID != base || head.Branch != "icode/test" {
		t.Fatalf("new worktree head = %+v", head)
	}
	infos, err := wt.Repository().Worktrees(ctx)
	if err != nil || len(infos) != 2 {
		t.Fatalf("worktrees = %+v, %v", infos, err)
	}

	if err := wt.Repository().RemoveWorktree(ctx, RemoveWorktreeInput{Path: path}); err != nil {
		t.Fatalf("RemoveWorktree: %v", err)
	}
	infos, err = wt.Repository().Worktrees(ctx)
	if err != nil || len(infos) != 1 {
		t.Fatalf("worktrees after remove = %+v, %v", infos, err)
	}
}

func TestHandleIdentity(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")

	first := openWorktree(t, engine, dir)
	second, err := engine.OpenWorktree(context.Background(), dir)
	if err != nil {
		t.Fatalf("OpenWorktree: %v", err)
	}
	if first != second {
		t.Fatal("OpenWorktree returned distinct handles for the same checkout")
	}
	if first.Repository() != second.Repository() {
		t.Fatal("worktrees do not share a Repository handle")
	}
	third, err := engine.OpenRepository(context.Background(), dir)
	if err != nil {
		t.Fatalf("OpenRepository: %v", err)
	}
	if third != first.Repository() {
		t.Fatal("OpenRepository returned a distinct handle")
	}
}
