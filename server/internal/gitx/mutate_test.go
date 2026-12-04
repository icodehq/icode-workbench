package gitx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestStageUnstageDiscard(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	writeFile(t, dir, "a.txt", "two\n")
	writeFile(t, dir, "u.txt", "u\n")

	batch, err := wt.SetPathsStaged(ctx, []PathTarget{
		{Path: "a.txt", Area: AreaUnstaged},
		{Path: "u.txt", Area: AreaUntracked},
	}, true)
	if err != nil || batch.Applied != 2 {
		t.Fatalf("stage = %+v, %v", batch, err)
	}

	batch, err = wt.SetPathsStaged(ctx, []PathTarget{{Path: "a.txt", Area: AreaStaged}}, false)
	if err != nil || batch.Applied != 1 {
		t.Fatalf("unstage = %+v, %v", batch, err)
	}
	status, err := wt.Status(ctx, StatusOptions{})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if len(entriesOfArea(status.Entries, AreaStaged)) != 1 { // u.txt remains staged
		t.Fatalf("staged after unstage = %+v", status.Entries)
	}

	batch, err = wt.Discard(ctx, []PathTarget{
		{Path: "a.txt", Area: AreaUnstaged},
		{Path: "u.txt", Area: AreaStaged, Status: ChangeAdded},
	}, "")
	if err != nil {
		t.Fatalf("Discard: %v", err)
	}
	if batch.Failed != 0 {
		t.Fatalf("discard = %+v", batch)
	}
	if got := gitRun(t, dir, "show", "HEAD:a.txt"); got != "one" {
		t.Fatalf("a.txt after discard = %q", got)
	}
	if _, err := wt.Status(ctx, StatusOptions{}); err != nil {
		t.Fatalf("Status: %v", err)
	}
}

func TestDiscardRejectsStaleRevision(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	writeFile(t, dir, "a.txt", "two\n")
	status, err := wt.Status(ctx, StatusOptions{})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if _, err := wt.Discard(ctx, []PathTarget{{Path: "a.txt", Area: AreaUnstaged}}, status.Revision); err != nil {
		t.Fatalf("fresh discard: %v", err)
	}

	writeFile(t, dir, "a.txt", "three\n")
	writeFile(t, dir, "b.txt", "new path\n")
	_, err = wt.Discard(ctx, []PathTarget{{Path: "a.txt", Area: AreaUnstaged}}, status.Revision)
	if !errors.Is(err, ErrStaleStatus) {
		t.Fatalf("err = %v, want ErrStaleStatus", err)
	}
}

func TestAmend(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	base := commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)

	amended, err := wt.Amend(context.Background(), "amended message", AmendOptions{})
	if err != nil {
		t.Fatalf("Amend: %v", err)
	}
	if amended.OID == base || amended.Subject != "amended message" {
		t.Fatalf("amend = %+v", amended)
	}
}

func TestApplyPatch(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n")
	commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	patch := "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,4 +1,4 @@\n one\n-two\n+TWO\n three\n four\n@@ -7,2 +7,2 @@\n-seven\n+SEVEN\n eight\n"
	if err := wt.ApplyPatch(ctx, ApplyPatchInput{Path: "a.txt", Patch: patch}); err != nil {
		t.Fatalf("ApplyPatch: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "a.txt"))
	if err != nil {
		t.Fatalf("read a.txt: %v", err)
	}
	if string(data) != "one\nTWO\nthree\nfour\nfive\nsix\nSEVEN\neight\n" {
		t.Fatalf("content = %q", data)
	}

	bad := "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-c\n+d\n"
	if err := wt.ApplyPatch(ctx, ApplyPatchInput{Path: "a.txt", Patch: bad}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("bad patch err = %v, want ErrInvalidArgument", err)
	}
}
