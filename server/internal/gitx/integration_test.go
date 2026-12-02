package gitx

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestMergeConflictContinue(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "base\n")
	commitAll(t, dir, "base")
	gitRun(t, dir, "checkout", "-b", "side")
	writeFile(t, dir, "a.txt", "side\n")
	sideOID := commitAll(t, dir, "side")
	gitRun(t, dir, "checkout", "main")
	writeFile(t, dir, "a.txt", "main\n")
	commitAll(t, dir, "main")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	result, err := wt.Merge(ctx, sideOID)
	if err != nil {
		t.Fatalf("Merge: %v", err)
	}
	if !result.Conflict || len(result.Files) != 1 || result.Files[0] != "a.txt" {
		t.Fatalf("merge result = %+v", result)
	}
	state, err := wt.OperationState(ctx)
	if err != nil || state != OperationMerge {
		t.Fatalf("OperationState = %q, %v", state, err)
	}

	conflict, err := wt.ConflictFile(ctx, "a.txt")
	if err != nil {
		t.Fatalf("ConflictFile: %v", err)
	}
	if conflict.Ours == nil || conflict.Theirs == nil {
		t.Fatalf("conflict sides = %+v", conflict)
	}
	if !strings.Contains(conflict.Ours.Text, "main") || !strings.Contains(conflict.Theirs.Text, "side") {
		t.Fatalf("sides = %q / %q", conflict.Ours.Text, conflict.Theirs.Text)
	}

	if _, err := wt.ContinueOperation(ctx); !errors.Is(err, ErrUnresolved) {
		t.Fatalf("continue with conflicts err = %v, want ErrUnresolved", err)
	}
	writeFile(t, dir, "a.txt", "resolved\n")
	if err := wt.ResolveConflict(ctx, "a.txt"); err != nil {
		t.Fatalf("ResolveConflict: %v", err)
	}
	if _, err := wt.ContinueOperation(ctx); err != nil {
		t.Fatalf("ContinueOperation: %v", err)
	}
	state, err = wt.OperationState(ctx)
	if err != nil || state != OperationNone {
		t.Fatalf("state after continue = %q, %v", state, err)
	}
	if got := gitRun(t, dir, "show", "HEAD:a.txt"); got != "resolved" {
		t.Fatalf("resolved content = %q", got)
	}
}

func TestMergeAbort(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "base\n")
	commitAll(t, dir, "base")
	gitRun(t, dir, "checkout", "-b", "side")
	writeFile(t, dir, "a.txt", "side\n")
	sideOID := commitAll(t, dir, "side")
	gitRun(t, dir, "checkout", "main")
	writeFile(t, dir, "a.txt", "main\n")
	commitAll(t, dir, "main")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	result, err := wt.Merge(ctx, sideOID)
	if err != nil || !result.Conflict {
		t.Fatalf("Merge = %+v, %v", result, err)
	}
	kind, err := wt.AbortOperation(ctx)
	if err != nil || kind != OperationMerge {
		t.Fatalf("AbortOperation = %q, %v", kind, err)
	}
	state, err := wt.OperationState(ctx)
	if err != nil || state != OperationNone {
		t.Fatalf("state after abort = %q, %v", state, err)
	}
	if got := gitRun(t, dir, "show", "HEAD:a.txt"); got != "main" {
		t.Fatalf("content after abort = %q", got)
	}
}

func TestCherryPickRevertReset(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "base.txt", "base\n")
	commitAll(t, dir, "base")
	gitRun(t, dir, "checkout", "-b", "side")
	writeFile(t, dir, "side.txt", "side\n")
	sideOID := commitAll(t, dir, "side")
	gitRun(t, dir, "checkout", "main")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	pick, err := wt.CherryPick(ctx, sideOID)
	if err != nil {
		t.Fatalf("CherryPick: %v", err)
	}
	if pick.Conflict || pick.HeadOID == "" {
		t.Fatalf("cherry-pick = %+v", pick)
	}
	if got := gitRun(t, dir, "show", "HEAD:side.txt"); got != "side" {
		t.Fatalf("picked content = %q", got)
	}

	revert, err := wt.Revert(ctx, pick.HeadOID)
	if err != nil {
		t.Fatalf("Revert: %v", err)
	}
	if revert.Conflict {
		t.Fatalf("revert = %+v", revert)
	}
	if _, err := gitRunNoFail(t, dir, "cat-file", "-e", "HEAD:side.txt"); err == nil {
		t.Fatal("revert did not remove side.txt")
	}

	reset, err := wt.Reset(ctx, sideOID, ResetSoft)
	if err != nil {
		t.Fatalf("Reset: %v", err)
	}
	if reset.OID != sideOID || reset.Branch != "main" {
		t.Fatalf("reset = %+v", reset)
	}
}

func TestMergeFastForward(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	first := commitAll(t, dir, "first")
	writeFile(t, dir, "a.txt", "two\n")
	second := commitAll(t, dir, "second")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	if err := wt.MergeFastForward(ctx, first); err != nil {
		t.Fatalf("fast-forward to ancestor: %v", err)
	}
	head, err := wt.Head(ctx)
	if err != nil || head.OID != second {
		t.Fatalf("head = %+v, %v", head, err)
	}

	gitRun(t, dir, "checkout", "-b", "sibling", first)
	writeFile(t, dir, "sib.txt", "s\n")
	siblingOID := commitAll(t, dir, "sibling")
	gitRun(t, dir, "checkout", "main")
	if err := openWorktree(t, engine, dir).MergeFastForward(ctx, siblingOID); !errors.Is(err, ErrNonFastForward) {
		t.Fatalf("non-ff err = %v, want ErrNonFastForward", err)
	}
}

func TestNoOperationErrors(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	if _, err := wt.ContinueOperation(context.Background()); !errors.Is(err, ErrNoOperation) {
		t.Fatalf("continue err = %v, want ErrNoOperation", err)
	}
	if _, err := wt.AbortOperation(context.Background()); !errors.Is(err, ErrNoOperation) {
		t.Fatalf("abort err = %v, want ErrNoOperation", err)
	}
}
