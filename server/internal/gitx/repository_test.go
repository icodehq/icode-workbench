package gitx

import (
	"context"
	"errors"
	"testing"
)

func TestRefsAndCAS(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	base := commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	repo := wt.Repository()
	ctx := context.Background()

	refs, err := repo.Refs(ctx, RefsOptions{IncludeRemotes: true})
	if err != nil {
		t.Fatalf("Refs: %v", err)
	}
	found := false
	for _, ref := range refs {
		if ref.Name == "main" && ref.Head && ref.OID == base {
			found = true
		}
	}
	if !found {
		t.Fatalf("main ref = %+v", refs)
	}

	if err := repo.CreateBranch(ctx, "feature", base); err != nil {
		t.Fatalf("CreateBranch: %v", err)
	}
	if oid, err := repo.ResolveRef(ctx, "refs/heads/feature"); err != nil || oid != base {
		t.Fatalf("ResolveRef = %q, %v", oid, err)
	}

	writeFile(t, dir, "b.txt", "two\n")
	second := commitAll(t, dir, "second")
	if err := repo.CompareAndSwapRef(ctx, "refs/heads/feature", second, "2222222222222222222222222222222222222222"); !errors.Is(err, ErrRefMoved) {
		t.Fatalf("CAS err = %v, want ErrRefMoved", err)
	}
	if err := repo.CompareAndSwapRef(ctx, "refs/heads/feature", second, base); err != nil {
		t.Fatalf("CAS: %v", err)
	}
	ancestor, err := repo.IsAncestor(ctx, base, second)
	if err != nil || !ancestor {
		t.Fatalf("IsAncestor = %v, %v", ancestor, err)
	}
}
