package gitx

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func TestOpenAndStatus(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	wt := openWorktree(t, engine, dir)

	head, err := wt.Head(context.Background())
	if err != nil {
		t.Fatalf("Head: %v", err)
	}
	if !head.Unborn || head.Branch != "main" {
		t.Fatalf("Head = %+v, want unborn on main", head)
	}

	status, err := wt.Status(context.Background(), StatusOptions{})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if len(status.Entries) != 0 {
		t.Fatalf("clean status has %d entries", len(status.Entries))
	}

	writeFile(t, dir, "a.txt", "hello\n")
	status, err = wt.Status(context.Background(), StatusOptions{})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if len(status.Entries) != 1 {
		t.Fatalf("status entries = %+v", status.Entries)
	}
	entry := status.Entries[0]
	if entry.Path != "a.txt" || entry.Area != AreaUntracked || entry.Code != "??" {
		t.Fatalf("entry = %+v", entry)
	}
	if status.Revision == "" || !strings.HasPrefix(status.Revision, "v1:") {
		t.Fatalf("revision = %q", status.Revision)
	}
}

func TestStatusParserRecords(t *testing.T) {
	parser := newStatusParser(100)
	input := strings.Join([]string{
		"# branch.oid abc123",
		"# branch.head main",
		"# branch.upstream origin/main",
		"# branch.ab +2 -3",
		"1 M. N... 100644 100644 100644 aaaa bbbb a.txt",
		"2 R. N... 100644 100644 100644 aaaa bbbb R100 new.txt",
		"old.txt",
		"? untracked.txt",
		"u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict.txt",
	}, "\x00") + "\x00"
	if err := parser.Write([]byte(input)); err != nil {
		t.Fatalf("Write: %v", err)
	}
	status := parser.finish()
	if status.Branch.Branch != "main" || status.Branch.HeadOID != "abc123" ||
		status.Branch.Upstream != "origin/main" || status.Branch.Ahead != 2 || status.Branch.Behind != 3 {
		t.Fatalf("branch = %+v", status.Branch)
	}
	if status.StatusLength != 4 {
		t.Fatalf("statusLength = %d, want 4", status.StatusLength)
	}
	byPath := make(map[string]StatusEntry)
	for _, entry := range status.Entries {
		byPath[entry.Path] = entry
	}
	if entry := byPath["a.txt"]; entry.Area != AreaStaged || entry.Code != "M " {
		t.Fatalf("a.txt = %+v", entry)
	}
	if entry := byPath["new.txt"]; entry.Area != AreaStaged || entry.OldPath != "old.txt" || entry.Status != ChangeRenamed {
		t.Fatalf("rename = %+v", entry)
	}
	if entry := byPath["untracked.txt"]; entry.Area != AreaUntracked || entry.Code != "??" {
		t.Fatalf("untracked = %+v", entry)
	}
	if entry := byPath["conflict.txt"]; entry.Area != AreaConflicted || entry.Code != "UU" {
		t.Fatalf("conflict = %+v", entry)
	}
	if status.Revision == "" {
		t.Fatal("revision is empty")
	}
}

func TestStatusParserSplitChunksAndLimit(t *testing.T) {
	parser := newStatusParser(2)
	first := "? one.txt\x00? two"
	second := ".txt\x00? three.txt\x00"
	if err := parser.Write([]byte(first)); err != nil {
		t.Fatalf("Write: %v", err)
	}
	err := parser.Write([]byte(second))
	if !errors.Is(err, errStatusLimit) {
		t.Fatalf("Write error = %v, want errStatusLimit", err)
	}
	status := parser.finish()
	if !status.LimitHit {
		t.Fatal("LimitHit = false")
	}
	if status.StatusLength != 2 {
		t.Fatalf("statusLength = %d, want 2", status.StatusLength)
	}
	if len(status.Entries) != 2 || status.Entries[1].Path != "two.txt" {
		t.Fatalf("entries = %+v", status.Entries)
	}
}

func TestStatusStatsAndStagedDiff(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	writeFile(t, dir, "a.txt", "one\ntwo\n")
	gitRun(t, dir, "add", "a.txt")
	status, err := wt.Status(ctx, StatusOptions{IncludeStats: true})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	staged := entriesOfArea(status.Entries, AreaStaged)
	if len(staged) != 1 {
		t.Fatalf("staged = %+v", status.Entries)
	}
	if staged[0].Additions == nil || *staged[0].Additions != 1 {
		t.Fatalf("additions = %+v", staged[0])
	}
	if staged[0].Deletions == nil || *staged[0].Deletions != 0 {
		t.Fatalf("deletions = %+v", staged[0])
	}

	diff, err := wt.StagedDiff(ctx)
	if err != nil {
		t.Fatalf("StagedDiff: %v", err)
	}
	if !strings.Contains(diff.Patch, "+two") {
		t.Fatalf("staged diff = %q", diff.Patch)
	}

	batch, err := wt.Discard(ctx, []PathTarget{{Path: "a.txt", Area: AreaStaged, Status: ChangeModified}}, "")
	if err != nil || batch.Failed != 0 {
		t.Fatalf("discard staged = %+v, %v", batch, err)
	}
	if got := gitRun(t, dir, "show", ":a.txt"); got != "one" {
		t.Fatalf("index content after discard = %q", got)
	}
	if got := gitRun(t, dir, "show", "HEAD:a.txt"); got != "one" {
		t.Fatalf("head content = %q", got)
	}
}

func TestStatusLimitStopsEarly(t *testing.T) {
	engine, err := newLimitedEngine(t, 2)
	if err != nil {
		t.Fatalf("engine: %v", err)
	}
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "a\n")
	writeFile(t, dir, "b.txt", "b\n")
	writeFile(t, dir, "c.txt", "c\n")
	wt := openWorktree(t, engine, dir)
	status, err := wt.Status(context.Background(), StatusOptions{})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if !status.LimitHit || status.StatusLength != 2 || len(status.Entries) != 2 {
		t.Fatalf("status = %+v", status)
	}
}

func fakeStatusWorktree(t *testing.T, streamOut string, diffHandler func(req execx.Request) execx.Result) (*Worktree, *execx.Fake) {
	t.Helper()
	fake := &execx.Fake{
		StreamHandler: func(_ context.Context, req execx.Request, handlers execx.StreamHandlers) (execx.StreamResult, error) {
			if containsString(req.Argv, "status") && handlers.Stdout != nil {
				if err := handlers.Stdout([]byte(streamOut)); err != nil {
					return execx.StreamResult{}, err
				}
			}
			return execx.StreamResult{}, nil
		},
	}
	fake.Handler = func(_ context.Context, req execx.Request) (execx.Result, error) {
		if len(req.Argv) > 1 && req.Argv[len(req.Argv)-1] == "--version" {
			return execx.Result{Stdout: "git version 2.53.0\n"}, nil
		}
		if containsString(req.Argv, "diff") && diffHandler != nil {
			return diffHandler(req), nil
		}
		return execx.Result{}, nil
	}
	engine, err := New(fake, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	repo := &Repository{engine: engine, commonDir: "/repo/.git", root: "/repo", queue: newKeyedQueue()}
	wt := &Worktree{engine: engine, repo: repo, dir: "/repo", gitDir: "/repo/.git", queue: newKeyedQueue()}
	return wt, fake
}

func TestStatusStatsSkipsDiffWhenNoTrackedChanges(t *testing.T) {
	wt, fake := fakeStatusWorktree(t,
		"# branch.oid abc\x00# branch.head main\x00? note.txt\x00", nil)
	status, err := wt.Status(context.Background(), StatusOptions{IncludeStats: true})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if len(status.Entries) != 1 || status.Entries[0].Path != "note.txt" {
		t.Fatalf("entries = %+v", status.Entries)
	}
	for _, req := range fake.Requests() {
		if containsString(req.Argv, "diff") {
			t.Fatalf("unexpected diff command for untracked-only status: %+v", req.Argv)
		}
	}
}

func TestStatusStatsRestrictsDiffToChangedPaths(t *testing.T) {
	streamOut := strings.Join([]string{
		"# branch.oid abc",
		"# branch.head main",
		"2 R. N... 100644 100644 100644 aaaa bbbb R100 new.txt",
		"old.txt",
		"1 .M N... 100644 100644 100644 aaaa bbbb unstaged.txt",
		"? note.txt",
	}, "\x00") + "\x00"
	wt, fake := fakeStatusWorktree(t, streamOut, func(req execx.Request) execx.Result {
		if containsString(req.Argv, "--cached") {
			return execx.Result{Stdout: "4\t0\tnew.txt\x00"}
		}
		return execx.Result{Stdout: "1\t2\tunstaged.txt\x00"}
	})
	status, err := wt.Status(context.Background(), StatusOptions{IncludeStats: true})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	var diffs [][]string
	for _, req := range fake.Requests() {
		if containsString(req.Argv, "diff") {
			diffs = append(diffs, req.Argv)
		}
	}
	if len(diffs) != 2 {
		t.Fatalf("diff requests = %d, want 2: %+v", len(diffs), diffs)
	}
	var stagedArgs, unstagedArgs []string
	for _, args := range diffs {
		if containsString(args, "--cached") {
			stagedArgs = args
		} else {
			unstagedArgs = args
		}
	}
	for _, want := range []string{"new.txt", "old.txt"} {
		if !containsString(stagedArgs, want) {
			t.Fatalf("staged diff argv = %+v, want %q", stagedArgs, want)
		}
	}
	if containsString(stagedArgs, "unstaged.txt") || containsString(stagedArgs, "note.txt") {
		t.Fatalf("staged diff argv includes unrelated paths: %+v", stagedArgs)
	}
	if !containsString(unstagedArgs, "unstaged.txt") {
		t.Fatalf("unstaged diff argv = %+v", unstagedArgs)
	}
	if containsString(unstagedArgs, "new.txt") || containsString(unstagedArgs, "old.txt") || containsString(unstagedArgs, "note.txt") {
		t.Fatalf("unstaged diff argv includes unrelated paths: %+v", unstagedArgs)
	}
	var renamed, unstaged *StatusEntry
	for i := range status.Entries {
		switch status.Entries[i].Path {
		case "new.txt":
			renamed = &status.Entries[i]
		case "unstaged.txt":
			unstaged = &status.Entries[i]
		}
	}
	if renamed == nil || renamed.OldPath != "old.txt" || renamed.Additions == nil || *renamed.Additions != 4 {
		t.Fatalf("renamed entry = %+v", renamed)
	}
	if unstaged == nil || unstaged.Additions == nil || *unstaged.Additions != 1 || unstaged.Deletions == nil || *unstaged.Deletions != 2 {
		t.Fatalf("unstaged entry = %+v", unstaged)
	}
}

func TestBatchStatusStatGroupsKeepsRenameTogether(t *testing.T) {
	groups := [][]string{
		{"a.txt"},
		{"new.txt", "old.txt"},
		{"b.txt"},
	}
	batches := batchStatusStatGroups(groups)
	if len(batches) != 1 {
		t.Fatalf("batches = %+v", batches)
	}
	want := []string{"a.txt", "new.txt", "old.txt", "b.txt"}
	if len(batches[0]) != len(want) {
		t.Fatalf("batch = %+v", batches[0])
	}
	for i := range want {
		if batches[0][i] != want[i] {
			t.Fatalf("batch = %+v, want %+v", batches[0], want)
		}
	}
}

func TestStatusParserHidesWriterTempFiles(t *testing.T) {
	parser := newStatusParser(100)
	input := strings.Join([]string{
		"? visible.txt",
		"? .icode-write-upload-abc.part",
		"? dir/.icode-write-123",
	}, "\x00") + "\x00"
	if err := parser.Write([]byte(input)); err != nil {
		t.Fatalf("Write: %v", err)
	}
	status := parser.finish()
	if len(status.Entries) != 1 || status.Entries[0].Path != "visible.txt" {
		t.Fatalf("entries = %+v", status.Entries)
	}
}
