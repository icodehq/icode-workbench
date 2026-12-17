package fsx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestResolveDirectory(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	if err := os.MkdirAll(filepath.Join(root, "src", "ui"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	mustWrite(t, root, "README.md", "x")

	rootDir, err := workspace.ResolveDirectory(ctx, "")
	if err != nil || rootDir.Path != "" || rootDir.Absolute != workspace.Root() {
		t.Fatalf("root resolve = %+v, %v", rootDir, err)
	}
	nested, err := workspace.ResolveDirectory(ctx, "src/ui")
	if err != nil || nested.Path != "src/ui" || nested.Absolute != filepath.Join(workspace.Root(), "src", "ui") {
		t.Fatalf("nested resolve = %+v, %v", nested, err)
	}
	if _, err := workspace.ResolveDirectory(ctx, "README.md"); !errors.Is(err, ErrNotDir) {
		t.Fatalf("file resolve = %v, want ErrNotDir", err)
	}
	if _, err := workspace.ResolveDirectory(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing resolve = %v, want ErrNotFound", err)
	}
	for _, bad := range []string{"../outside", "/etc", "src/../src"} {
		if _, err := workspace.ResolveDirectory(ctx, bad); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("resolve(%q) = %v, want ErrInvalidArgument", bad, err)
		}
	}
	if err := os.MkdirAll(filepath.Join(root, ".git", "objects"), 0o755); err != nil {
		t.Fatalf("mkdir .git: %v", err)
	}
	if _, err := workspace.ResolveDirectory(ctx, ".git"); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf(".git resolve = %v, want ErrInvalidArgument", err)
	}
	if err := os.MkdirAll(filepath.Join(root, ".GIT"), 0o755); err != nil {
		t.Fatalf("mkdir .GIT: %v", err)
	}
	if _, err := workspace.ResolveDirectory(ctx, ".GIT"); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf(".GIT resolve = %v, want ErrInvalidArgument", err)
	}
}

func TestResolveDirectorySymlinks(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	if err := os.MkdirAll(filepath.Join(root, "real", "sub"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.Symlink(filepath.Join("real", "sub"), filepath.Join(root, "inside")); err == nil {
		resolved, err := workspace.ResolveDirectory(ctx, "inside")
		if err != nil || resolved.Path != "real/sub" || resolved.Absolute != filepath.Join(workspace.Root(), "real", "sub") {
			t.Fatalf("contained symlink = %+v, %v", resolved, err)
		}
	} else {
		t.Logf("contained symlink skipped: %v", err)
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "escape")); err == nil {
		if _, err := workspace.ResolveDirectory(ctx, "escape"); !errors.Is(err, ErrOutsideWorkspace) {
			t.Fatalf("escaping symlink = %v, want ErrOutsideWorkspace", err)
		}
	} else {
		t.Logf("escaping symlink skipped: %v", err)
	}
}
