package gitx

import (
	"context"
	"strings"
	"testing"
)

func TestWorkingTreeDiff(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "old\n")
	commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	writeFile(t, dir, "a.txt", "new\n")
	diff, err := wt.Diff(ctx, DiffInput{Path: "a.txt", Scope: DiffUnstaged})
	if err != nil {
		t.Fatalf("Diff: %v", err)
	}
	if !strings.Contains(diff.Patch, "-old") || !strings.Contains(diff.Patch, "+new") {
		t.Fatalf("patch = %q", diff.Patch)
	}

	writeFile(t, dir, "added.txt", "added\n")
	untrackedDiff, err := wt.Diff(ctx, DiffInput{Path: "added.txt", Scope: DiffUntracked})
	if err != nil {
		t.Fatalf("untracked Diff: %v", err)
	}
	if !strings.Contains(untrackedDiff.Patch, "+added") {
		t.Fatalf("untracked patch = %q", untrackedDiff.Patch)
	}
}
