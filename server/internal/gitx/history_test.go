package gitx

import (
	"context"
	"strings"
	"testing"
)

func TestCommitAndHistory(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	writeFile(t, dir, "a.txt", "one\n")
	batch, err := wt.SetPathsStaged(ctx, []PathTarget{{Path: "a.txt", Area: AreaUntracked}}, true)
	if err != nil {
		t.Fatalf("stage: %v", err)
	}
	if batch.Applied != 1 {
		t.Fatalf("batch = %+v", batch)
	}
	status, err := wt.Status(ctx, StatusOptions{})
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if len(entriesOfArea(status.Entries, AreaStaged)) != 1 {
		t.Fatalf("staged entries = %+v", status.Entries)
	}

	commit, err := wt.Commit(ctx, "initial commit", CommitOptions{})
	if err != nil {
		t.Fatalf("Commit: %v", err)
	}
	if commit.OID == "" || commit.Subject != "initial commit" || commit.Files != 1 {
		t.Fatalf("commit = %+v", commit)
	}

	writeFile(t, dir, "a.txt", "two\n")
	commit2, err := wt.Commit(ctx, "second", CommitOptions{All: true})
	if err != nil {
		t.Fatalf("Commit all: %v", err)
	}
	if commit2.OID == commit.OID {
		t.Fatal("second commit did not advance HEAD")
	}

	page, err := wt.Log(ctx, LogOptions{})
	if err != nil {
		t.Fatalf("Log: %v", err)
	}
	if len(page.Commits) != 2 {
		t.Fatalf("commits = %+v", page.Commits)
	}
	if page.Branch != "main" || page.HeadOID != commit2.OID {
		t.Fatalf("page = %+v", page)
	}
	if page.Commits[0].Subject != "second" || page.Commits[1].Subject != "initial commit" {
		t.Fatalf("subjects = %q, %q", page.Commits[0].Subject, page.Commits[1].Subject)
	}

	detail, err := wt.Repository().CommitDetail(ctx, commit.OID)
	if err != nil {
		t.Fatalf("CommitDetail: %v", err)
	}
	if len(detail.Files) != 1 || detail.Files[0].Path != "a.txt" || detail.Files[0].Status != ChangeAdded {
		t.Fatalf("detail = %+v", detail)
	}
	if detail.ParentOID != "" {
		t.Fatalf("root commit ParentOID = %q, want empty", detail.ParentOID)
	}

	withParent, err := wt.Repository().CommitDetailWithParent(ctx, commit2.OID, commit.OID)
	if err != nil {
		t.Fatalf("CommitDetailWithParent: %v", err)
	}
	if withParent.ParentOID != commit.OID {
		t.Fatalf("explicit parent = %q, want %q", withParent.ParentOID, commit.OID)
	}
	rootStyle, err := wt.Repository().CommitDetailWithParent(ctx, commit.OID, EmptyTreeOID)
	if err != nil {
		t.Fatalf("CommitDetailWithParent(empty tree): %v", err)
	}
	if rootStyle.ParentOID != "" {
		t.Fatalf("empty-tree parent = %q, want empty", rootStyle.ParentOID)
	}
}

func TestCommitDetailMergeParents(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "a.txt", "base\n")
	commitAll(t, dir, "base")
	gitRun(t, dir, "checkout", "-b", "side")
	writeFile(t, dir, "b.txt", "side\n")
	side := commitAll(t, dir, "side")
	gitRun(t, dir, "checkout", "main")
	writeFile(t, dir, "c.txt", "main\n")
	mainCommit := commitAll(t, dir, "main")
	gitRun(t, dir, "merge", "--no-ff", "side", "-m", "merge")
	merge := gitRun(t, dir, "rev-parse", "HEAD")

	wt := openWorktree(t, engine, dir)
	repo := wt.Repository()
	ctx := context.Background()

	first, err := repo.CommitDetail(ctx, merge)
	if err != nil {
		t.Fatalf("CommitDetail: %v", err)
	}
	if first.ParentOID != mainCommit {
		t.Fatalf("default parent = %q, want %q", first.ParentOID, mainCommit)
	}
	if len(first.Files) != 1 || first.Files[0].Path != "b.txt" {
		t.Fatalf("default parent files = %+v", first.Files)
	}

	other, err := repo.CommitDetailWithParent(ctx, merge, side)
	if err != nil {
		t.Fatalf("CommitDetailWithParent: %v", err)
	}
	if other.ParentOID != side {
		t.Fatalf("explicit parent = %q, want %q", other.ParentOID, side)
	}
	if len(other.Files) != 1 || other.Files[0].Path != "c.txt" {
		t.Fatalf("explicit parent files = %+v", other.Files)
	}
}

func TestLogPagination(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	for i := 0; i < 3; i++ {
		writeFile(t, dir, "a.txt", strings.Repeat("x", i+1))
		commitAll(t, dir, "commit")
	}
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	page, err := wt.Log(ctx, LogOptions{Limit: 2})
	if err != nil {
		t.Fatalf("Log: %v", err)
	}
	if len(page.Commits) != 2 || !page.HasMore || page.NextSkip != 2 {
		t.Fatalf("page = %+v", page)
	}
	second, err := wt.Log(ctx, LogOptions{Limit: 2, Skip: page.NextSkip})
	if err != nil {
		t.Fatalf("Log page 2: %v", err)
	}
	if len(second.Commits) != 1 || second.HasMore || second.NextSkip != 3 {
		t.Fatalf("second page = %+v", second)
	}
}

func TestDetachedHeadAndUnbornLog(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	page, err := wt.Log(ctx, LogOptions{})
	if err != nil {
		t.Fatalf("unborn Log: %v", err)
	}
	if page.Branch != "main" || len(page.Commits) != 0 || page.HeadOID != "" {
		t.Fatalf("unborn log = %+v", page)
	}

	writeFile(t, dir, "a.txt", "one\n")
	commitAll(t, dir, "base")
	gitRun(t, dir, "checkout", "--detach", "HEAD")
	head, err := wt.Head(ctx)
	if err != nil {
		t.Fatalf("Head: %v", err)
	}
	if !head.Detached || head.Branch != "" || head.OID == "" {
		t.Fatalf("detached head = %+v", head)
	}
	page, err = wt.Log(ctx, LogOptions{})
	if err != nil {
		t.Fatalf("detached Log: %v", err)
	}
	if page.Branch != "HEAD" || len(page.Commits) != 1 {
		t.Fatalf("detached log = %+v", page)
	}
}

func TestHistoryFileReads(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, ".gitignore", "*.log\n")
	writeFile(t, dir, "a.txt", "one\ntwo\n")
	commitAll(t, dir, "base")
	writeFile(t, dir, "debug.log", "ignored\n")
	wt := openWorktree(t, engine, dir)
	ctx := context.Background()

	ignored, err := wt.CheckIgnore(ctx, []string{"debug.log", "a.txt"})
	if err != nil {
		t.Fatalf("CheckIgnore: %v", err)
	}
	if len(ignored) != 1 || ignored[0] != "debug.log" {
		t.Fatalf("ignored = %+v", ignored)
	}

	blame, err := wt.Blame(ctx, "a.txt")
	if err != nil {
		t.Fatalf("Blame: %v", err)
	}
	if len(blame.Lines) != 2 || !blame.Lines[0].Committed {
		t.Fatalf("blame = %+v", blame)
	}

	file, err := wt.Repository().FileAtRevision(ctx, "HEAD", "a.txt")
	if err != nil {
		t.Fatalf("FileAtRevision: %v", err)
	}
	if file.Text != "one\ntwo\n" {
		t.Fatalf("file text = %q", file.Text)
	}
	indexFile, err := wt.IndexFile(ctx, "a.txt")
	if err != nil {
		t.Fatalf("IndexFile: %v", err)
	}
	if indexFile.Text != "one\ntwo\n" {
		t.Fatalf("index text = %q", indexFile.Text)
	}

	diff, err := wt.Repository().RevisionFileDiff(ctx, RevisionDiffInput{From: EmptyTreeOID, To: "HEAD", Path: "a.txt"})
	if err != nil {
		t.Fatalf("RevisionFileDiff: %v", err)
	}
	if !strings.Contains(diff.Patch, "+one") {
		t.Fatalf("revision diff = %q", diff.Patch)
	}
}
