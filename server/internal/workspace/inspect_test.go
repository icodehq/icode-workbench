package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestInspectPathRepository(t *testing.T) {
	service, _ := newTestService(t)
	repoPath := initRepo(t)
	if err := os.Mkdir(filepath.Join(repoPath, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}

	inspection, err := service.InspectPath(context.Background(), repoPath)
	if err != nil {
		t.Fatal(err)
	}
	if inspection.Kind != InspectRepository {
		t.Fatalf("kind=%q", inspection.Kind)
	}
	// Git reports the canonical path; on macOS temp dirs live under the /var
	// symlink and Windows temp dirs may use 8.3 short names.
	if !samePathKey(inspection.Root, repoPath) || !samePathKey(inspection.Path, repoPath) {
		t.Fatalf("path=%q root=%q", inspection.Path, inspection.Root)
	}
	if inspection.CurrentBranch != "main" || !inspection.HasCommit {
		t.Fatalf("branch=%q hasCommit=%v", inspection.CurrentBranch, inspection.HasCommit)
	}
	if inspection.CanInitialize {
		t.Fatal("existing repository must not be initializable")
	}

	sub, err := service.InspectPath(context.Background(), filepath.Join(repoPath, "sub"))
	if err != nil {
		t.Fatal(err)
	}
	if sub.Kind != InspectRepository || !samePathKey(sub.Root, repoPath) {
		t.Fatalf("subdir kind=%q root=%q", sub.Kind, sub.Root)
	}
}

func TestInspectPathUnborn(t *testing.T) {
	service, _ := newTestService(t)
	dir := t.TempDir()
	gitRun(t, dir, "init")
	gitRun(t, dir, "symbolic-ref", "HEAD", "refs/heads/main")
	gitRun(t, dir, "config", "user.name", "iCode Test")
	gitRun(t, dir, "config", "user.email", "test@icode.invalid")

	inspection, err := service.InspectPath(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if inspection.Kind != InspectUnborn {
		t.Fatalf("kind=%q", inspection.Kind)
	}
	if inspection.HasCommit || inspection.CurrentBranch != "main" {
		t.Fatalf("hasCommit=%v branch=%q", inspection.HasCommit, inspection.CurrentBranch)
	}
	if !inspection.Identity.Configured || inspection.Identity.Name != "iCode Test" {
		t.Fatalf("identity=%+v", inspection.Identity)
	}
	if !inspection.CanInitialize {
		t.Fatalf("canInitialize=false reason=%q", inspection.BlockedReason)
	}
}

func TestInspectPathGitlessAndParent(t *testing.T) {
	service, _ := newTestService(t)
	gitless := t.TempDir()
	if err := os.WriteFile(filepath.Join(gitless, "README.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	inspection, err := service.InspectPath(context.Background(), gitless)
	if err != nil {
		t.Fatal(err)
	}
	if inspection.Kind != InspectGitless {
		t.Fatalf("kind=%q", inspection.Kind)
	}
	if !inspection.CanInitialize {
		t.Fatalf("canInitialize=false reason=%q", inspection.BlockedReason)
	}
	if inspection.Identity.Configured {
		t.Fatalf("identity unexpectedly configured: %+v", inspection.Identity)
	}

	parent := t.TempDir()
	child := filepath.Join(parent, "child")
	if err := os.Mkdir(child, 0o755); err != nil {
		t.Fatal(err)
	}
	gitRun(t, child, "init")

	found, err := service.InspectPath(context.Background(), parent)
	if err != nil {
		t.Fatal(err)
	}
	if found.Kind != InspectParent || len(found.Repositories) != 1 {
		t.Fatalf("kind=%q candidates=%+v", found.Kind, found.Repositories)
	}
	if found.Repositories[0].Path != child || found.Repositories[0].DisplayName != "child" {
		t.Fatalf("candidate=%+v", found.Repositories[0])
	}
	if found.CanInitialize {
		t.Fatal("parent must not be initializable")
	}
}

func TestInspectPathErrors(t *testing.T) {
	service, _ := newTestService(t)
	root := t.TempDir()
	file := filepath.Join(root, "file.txt")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.InspectPath(context.Background(), filepath.Join(root, "missing")); !errors.Is(err, ErrPathNotFound) {
		t.Fatalf("missing: %v", err)
	}
	if _, err := service.InspectPath(context.Background(), file); !errors.Is(err, ErrNotDirectory) {
		t.Fatalf("file: %v", err)
	}
	if _, err := service.InspectPath(context.Background(), "relative"); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("relative: %v", err)
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(root, link); err == nil {
		if _, err := service.InspectPath(context.Background(), link); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("symlink: %v", err)
		}
	}

	corrupt := filepath.Join(root, "corrupt")
	if err := os.MkdirAll(filepath.Join(corrupt, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := service.InspectPath(context.Background(), corrupt); !errors.Is(err, ErrRepoNotGit) {
		t.Fatalf("corrupt .git: %v", err)
	}
}

func TestProtectedInitPath(t *testing.T) {
	root := string(filepath.Separator)
	if runtime.GOOS == "windows" {
		root = filepath.VolumeName(t.TempDir()) + string(filepath.Separator)
	}
	if !protectedInitPath(root) {
		t.Fatal("filesystem root should be protected")
	}
	if runtime.GOOS != "windows" {
		for _, path := range []string{"/home", "/root", "/mnt", "/mnt/c"} {
			if !protectedInitPath(path) {
				t.Fatalf("%s should be protected", path)
			}
		}
	}
	if protectedInitPath(t.TempDir()) {
		t.Fatal("a temporary project folder should not be protected")
	}
}
