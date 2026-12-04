package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func initTestWorktree(t *testing.T, engine *Engine, dir string) *Worktree {
	t.Helper()
	if err := engine.Init(context.Background(), dir); err != nil {
		t.Fatal(err)
	}
	if err := engine.ConfigSetLocal(context.Background(), dir, "user.name", "iCode Test"); err != nil {
		t.Fatal(err)
	}
	if err := engine.ConfigSetLocal(context.Background(), dir, "user.email", "test@icode.invalid"); err != nil {
		t.Fatal(err)
	}
	worktree, err := engine.OpenWorktree(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	return worktree
}

func TestInitStageAllAndFirstCommit(t *testing.T) {
	engine := newTestEngine(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "node_modules", "dep"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node_modules", "dep", "index.js"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("node_modules/\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	worktree := initTestWorktree(t, engine, dir)
	count, err := worktree.StageAll(context.Background(), []string{"node_modules/"})
	if err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("staged %d files, want README and .gitignore", count)
	}
	if _, err := worktree.Commit(context.Background(), "Initial commit", CommitOptions{
		AllowEmpty: true, NoVerify: true,
	}); err != nil {
		t.Fatal(err)
	}
	head, err := worktree.Head(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if head.Unborn || head.OID == "" {
		t.Fatal("expected a commit")
	}

	cmd := exec.Command("git", "-C", dir, "ls-files")
	cmd.Env = baseTestEnv()
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git ls-files: %v\n%s", err, out)
	}
	tracked := string(out)
	if !strings.Contains(tracked, "README.md") || !strings.Contains(tracked, ".gitignore") {
		t.Fatalf("tracked = %q", tracked)
	}
	if strings.Contains(tracked, "node_modules") {
		t.Fatalf("node_modules was staged: %q", tracked)
	}
}

func TestStageAllHonorsGeneratedIgnoreWithoutExcludes(t *testing.T) {
	engine := newTestEngine(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte("package main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("node_modules/\n.venv/\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "node_modules", "x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node_modules", "x", "index.js"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	worktree := initTestWorktree(t, engine, dir)
	count, err := worktree.StageAll(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("staged %d files", count)
	}
}

func TestEmptyFolderAllowsEmptyInitialCommit(t *testing.T) {
	engine := newTestEngine(t)
	dir := t.TempDir()
	worktree := initTestWorktree(t, engine, dir)

	count, err := worktree.StageAll(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("staged %d files in an empty folder", count)
	}
	if _, err := worktree.Commit(context.Background(), "Initial commit", CommitOptions{
		AllowEmpty: true, NoVerify: true,
	}); err != nil {
		t.Fatal(err)
	}
	head, err := worktree.Head(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if head.Unborn {
		t.Fatal("empty initial commit did not create HEAD")
	}
}
