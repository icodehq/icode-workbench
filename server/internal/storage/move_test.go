package storage

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func runGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	if dir != "" {
		cmd.Dir = dir
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return string(out)
}

func initRepoWithWorktree(t *testing.T, root string) (repo, worktree string) {
	t.Helper()
	repo = filepath.Join(root, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "init", "-q")
	runGit(t, repo, "config", "user.email", "test@example.com")
	runGit(t, repo, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "add", "README.md")
	runGit(t, repo, "commit", "-qm", "init")
	worktree = filepath.Join(root, "worktrees", "repo_1", "wt_1")
	if err := os.MkdirAll(filepath.Dir(worktree), 0o755); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "worktree", "add", "-q", "-b", "feature", worktree)
	if err := os.WriteFile(filepath.Join(worktree, "dirty.txt"), []byte("uncommitted\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return repo, worktree
}

func worktreePaths(output string) []string {
	var paths []string
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "worktree ") {
			paths = append(paths, filepath.ToSlash(strings.TrimPrefix(line, "worktree ")))
		}
	}
	return paths
}

// testGitDisplayRoot returns the root Git prints for the main checkout. CI
// temp paths can be spelled differently from t.TempDir() (for example an 8.3
// short name), so tests compare paths relative to the list's own root.
func testGitDisplayRoot(t *testing.T, output string) string {
	t.Helper()
	for _, path := range worktreePaths(output) {
		if strings.HasSuffix(path, "/repo") {
			return strings.TrimSuffix(path, "/repo")
		}
	}
	t.Fatalf("main worktree not found in:\n%s", output)
	return ""
}

func worktreeListHas(output, want string) bool {
	want = filepath.ToSlash(want)
	for _, path := range worktreePaths(output) {
		if path == want {
			return true
		}
	}
	return false
}

func TestMoveCopiesDataAndRepairsWorktrees(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	repo, worktree := initRepoWithWorktree(t, root)
	oldData := filepath.Join(root, "old")
	newData := filepath.Join(root, "new")
	if err := os.MkdirAll(oldData, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	store, err := hostdata.Open(filepath.Join(oldData, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Repositories().Insert(ctx, hostdata.Repository{
		ID: "repo_1", Path: repo, PathKey: hostdata.PathKey(repo), Name: "repo",
		DefaultBranch: "master", CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Worktrees().Insert(ctx, hostdata.Worktree{
		ID: "wt_1", RepoID: "repo_1", Kind: hostdata.WorktreeKindManaged,
		Path: worktree, PathKey: hostdata.PathKey(worktree), Branch: "feature",
		State: hostdata.WorktreeStateReady, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Sessions().Insert(ctx, hostdata.Session{
		ID: "ses_1", WorktreeID: "wt_1", Title: "chat", Kind: hostdata.SessionKindChat,
		Harness: "claude", State: hostdata.SessionStateExited, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	attachmentRel := filepath.Join("chat-attachments", "ses_1", "att_1-a.png")
	attachmentPath := filepath.Join(oldData, attachmentRel)
	if err := os.MkdirAll(filepath.Dir(attachmentPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(attachmentPath, []byte("png"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().InsertAttachment(ctx, hostdata.ChatAttachment{
		AttachmentID: "att_1", SessionID: "ses_1", Name: "a.png", Mime: "image/png",
		Size: 3, Path: attachmentPath, State: "staged", CreatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		filepath.Join(oldData, "providers", "p.json"),
		filepath.Join(oldData, "agent-sessions", "ses_1", "state.json"),
		filepath.Join(oldData, "activity", "tmp", "run.log"),
		filepath.Join(oldData, "host.json"),
		filepath.Join(oldData, "api.db"),
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	locationFile := filepath.Join(root, "location", LocationFileName)
	from := Location{DataDir: oldData, WorktreeRoot: filepath.Join(root, "worktrees")}
	to := Location{DataDir: newData, WorktreeRoot: filepath.Join(newData, "worktrees")}
	result, err := Move(ctx, MoveOptions{From: from, To: to, LocationFile: locationFile})
	if err != nil {
		t.Fatal(err)
	}
	if result.MovedWorktrees != 1 {
		t.Fatalf("moved worktrees = %d, want 1", result.MovedWorktrees)
	}
	newWorktree := filepath.Join(newData, "worktrees", "repo_1", "wt_1")
	if data, err := os.ReadFile(filepath.Join(newWorktree, "dirty.txt")); err != nil || string(data) != "uncommitted\n" {
		t.Fatalf("dirty file after move: %q %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(newData, "chat-attachments", "ses_1", "att_1-a.png")); err != nil {
		t.Fatalf("attachment not copied: %v", err)
	}
	list := runGit(t, repo, "worktree", "list", "--porcelain")
	displayRoot := testGitDisplayRoot(t, list)
	if !worktreeListHas(list, displayRoot+"/new/worktrees/repo_1/wt_1") {
		t.Fatalf("worktree list missing new path:\n%s", list)
	}
	if worktreeListHas(list, displayRoot+"/worktrees/repo_1/wt_1") {
		t.Fatalf("worktree list still contains old path:\n%s", list)
	}
	newStore, err := hostdata.Open(filepath.Join(newData, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	record, err := newStore.Worktrees().Get(ctx, "wt_1")
	if err != nil {
		t.Fatal(err)
	}
	if record.Path != newWorktree || record.PathKey != hostdata.PathKey(newWorktree) {
		t.Fatalf("worktree record = %+v", record)
	}
	attachment, err := newStore.Chat().GetAttachment(ctx, "ses_1", "att_1")
	if err != nil {
		t.Fatal(err)
	}
	if attachment.Path != filepath.Join(newData, attachmentRel) {
		t.Fatalf("attachment path = %q", attachment.Path)
	}
	if err := newStore.Close(); err != nil {
		t.Fatal(err)
	}
	after, err := LoadLocation(locationFile)
	if err != nil {
		t.Fatal(err)
	}
	if after.DataDir != newData || after.WorktreeRoot != filepath.Join(newData, "worktrees") {
		t.Fatalf("location = %+v", after)
	}
	if after.Previous == nil || after.Previous.DataDir != oldData {
		t.Fatalf("previous = %+v", after.Previous)
	}
	if _, err := os.Stat(worktree); err != nil {
		t.Fatalf("old worktree should remain as a backup: %v", err)
	}
	freed, err := Cleanup(locationFile)
	if err != nil {
		t.Fatal(err)
	}
	if freed == 0 {
		t.Fatal("cleanup freed 0 bytes")
	}
	if _, err := os.Stat(filepath.Join(oldData, "host.db")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old host.db should be removed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(oldData, "worktrees")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old worktrees should be removed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(oldData, "api.db")); err != nil {
		t.Fatalf("API data must survive cleanup: %v", err)
	}
	if _, err := os.Stat(filepath.Join(oldData, "host.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old host.json should be removed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(newData, "host.db")); err != nil {
		t.Fatalf("new data missing: %v", err)
	}
	afterCleanup, err := LoadLocation(locationFile)
	if err != nil {
		t.Fatal(err)
	}
	if afterCleanup.Previous != nil {
		t.Fatalf("previous not cleared: %+v", afterCleanup.Previous)
	}
}

func TestMoveRejectsNonEmptyTarget(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	_, _ = initRepoWithWorktree(t, root)
	oldData := filepath.Join(root, "old")
	newData := filepath.Join(root, "new")
	if err := os.MkdirAll(oldData, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldData, "host.db"), []byte("not really a db"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(newData, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(newData, "stray.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	locationFile := filepath.Join(root, "location", LocationFileName)
	_, err := Move(ctx, MoveOptions{
		From:         Location{DataDir: oldData, WorktreeRoot: filepath.Join(oldData, "worktrees")},
		To:           Location{DataDir: newData, WorktreeRoot: filepath.Join(newData, "worktrees")},
		LocationFile: locationFile,
	})
	if !errors.Is(err, ErrNotEmpty) {
		t.Fatalf("err = %v, want ErrNotEmpty", err)
	}
	if _, err := os.Stat(locationFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("location should not be written: %v", err)
	}
}

func TestMoveRefreshesPathKeyAfterSymlinkedTarget(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks on Windows needs extra privileges")
	}
	ctx := context.Background()
	root := t.TempDir()
	repo, worktree := initRepoWithWorktree(t, root)
	oldData := filepath.Join(root, "old")
	if err := os.MkdirAll(oldData, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	store, err := hostdata.Open(filepath.Join(oldData, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Repositories().Insert(ctx, hostdata.Repository{
		ID: "repo_1", Path: repo, PathKey: hostdata.PathKey(repo), Name: "repo",
		DefaultBranch: "main", CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Worktrees().Insert(ctx, hostdata.Worktree{
		ID: "wt_1", RepoID: "repo_1", Kind: hostdata.WorktreeKindManaged,
		Path: worktree, PathKey: hostdata.PathKey(worktree), Branch: "feature",
		State: hostdata.WorktreeStateReady, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	realTarget := t.TempDir()
	linkParent := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(realTarget, linkParent); err != nil {
		t.Fatal(err)
	}
	newData := filepath.Join(linkParent, "data")
	locationFile := filepath.Join(root, "location", LocationFileName)
	_, err = Move(ctx, MoveOptions{
		From:         Location{DataDir: oldData, WorktreeRoot: filepath.Join(root, "worktrees")},
		To:           Location{DataDir: newData, WorktreeRoot: filepath.Join(newData, "worktrees")},
		LocationFile: locationFile,
	})
	if err != nil {
		t.Fatal(err)
	}
	newWorktree := filepath.Join(newData, "worktrees", "repo_1", "wt_1")
	newStore, err := hostdata.Open(filepath.Join(newData, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer newStore.Close()
	record, err := newStore.Worktrees().Get(ctx, "wt_1")
	if err != nil {
		t.Fatal(err)
	}
	if want := hostdata.PathKey(newWorktree); record.PathKey != want {
		t.Fatalf("path key = %q, want resolved %q", record.PathKey, want)
	}
}

func TestRecoverRollsBackRepairedWorktree(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	repo, oldWorktree := initRepoWithWorktree(t, root)
	oldData := filepath.Join(root, "old")
	newData := filepath.Join(root, "new")
	if err := os.MkdirAll(oldData, 0o700); err != nil {
		t.Fatal(err)
	}
	newWorktree := filepath.Join(newData, "worktrees", "repo_1", "wt_1")
	if err := os.MkdirAll(filepath.Dir(newWorktree), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := CopyPath(ctx, oldWorktree, newWorktree); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(oldData, 0o700); err != nil {
		t.Fatal(err)
	}
	runGit(t, repo, "worktree", "repair", newWorktree)
	list := runGit(t, repo, "worktree", "list", "--porcelain")
	displayRoot := testGitDisplayRoot(t, list)
	if !worktreeListHas(list, displayRoot+"/new/worktrees/repo_1/wt_1") {
		t.Fatalf("setup repair failed:\n%s", list)
	}
	locationFile := filepath.Join(root, "location", LocationFileName)
	journal := Journal{
		Version: 1, Phase: "repairing",
		From:      Location{DataDir: oldData, WorktreeRoot: filepath.Join(root, "worktrees")},
		To:        Location{DataDir: newData, WorktreeRoot: filepath.Join(newData, "worktrees")},
		Target:    newData,
		Worktrees: []JournalWorktree{{RepoPath: repo, OldPath: oldWorktree, NewPath: newWorktree, Repaired: true}},
	}
	if err := SaveJournal(JournalPath(locationFile), journal); err != nil {
		t.Fatal(err)
	}
	if err := Recover(locationFile); err != nil {
		t.Fatal(err)
	}
	list = runGit(t, repo, "worktree", "list", "--porcelain")
	if !worktreeListHas(list, displayRoot+"/worktrees/repo_1/wt_1") {
		t.Fatalf("old worktree not restored:\n%s", list)
	}
	if worktreeListHas(list, displayRoot+"/new/worktrees/repo_1/wt_1") {
		t.Fatalf("new worktree still registered:\n%s", list)
	}
	if _, err := os.Stat(newData); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("new target should be removed: %v", err)
	}
	if _, err := os.Stat(JournalPath(locationFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("journal should be removed: %v", err)
	}
}
