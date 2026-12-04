package hostfs

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestBrowseListsDirectoriesOnly(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"alpha", "Beta", "repo", ".hidden"} {
		if err := os.Mkdir(filepath.Join(root, name), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(root, "repo", ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "file.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(filepath.Join(root, "alpha"), filepath.Join(root, "link"))

	browser := &Browser{HomeDir: func() (string, error) { return root, nil }, MaxEntries: 100}
	result, err := browser.Browse(context.Background(), "", false)
	if err != nil {
		t.Fatal(err)
	}
	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	if result.Path != resolvedRoot || result.Home != root {
		t.Fatalf("path=%q home=%q", result.Path, result.Home)
	}
	if result.Parent != filepath.Dir(resolvedRoot) {
		t.Fatalf("parent=%q", result.Parent)
	}
	names := make([]string, 0, len(result.Entries))
	for _, entry := range result.Entries {
		names = append(names, entry.Name)
		if entry.Name == "repo" && !entry.HasGit {
			t.Fatal("repo should be marked as containing .git")
		}
	}
	want := []string{"alpha", "Beta", "repo"}
	if len(names) != len(want) {
		t.Fatalf("names=%v wanted %v", names, want)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("names=%v wanted %v", names, want)
		}
	}
	if result.Truncated {
		t.Fatal("unexpected truncation")
	}

	hidden, err := browser.Browse(context.Background(), root, true)
	if err != nil {
		t.Fatal(err)
	}
	foundHidden := false
	for _, entry := range hidden.Entries {
		if entry.Name == ".hidden" {
			foundHidden = true
		}
	}
	if !foundHidden {
		t.Fatal("showHidden did not include .hidden")
	}
}

func TestBrowseErrors(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "file.txt")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	browser := NewBrowser()

	if _, err := browser.Browse(context.Background(), filepath.Join(root, "missing"), false); !errors.Is(err, ErrPathNotFound) {
		t.Fatalf("missing path: %v", err)
	}
	if _, err := browser.Browse(context.Background(), file, false); !errors.Is(err, ErrNotDirectory) {
		t.Fatalf("file path: %v", err)
	}
	if _, err := browser.Browse(context.Background(), "relative", false); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("relative path: %v", err)
	}
	if _, err := browser.Browse(context.Background(), root+"\x00x", false); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("NUL path: %v", err)
	}
}

func TestBrowseTruncatesAndResolvesStartingSymlink(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"a", "b"} {
		if err := os.Mkdir(filepath.Join(root, name), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	browser := &Browser{HomeDir: func() (string, error) { return root, nil }, MaxEntries: 1}
	result, err := browser.Browse(context.Background(), root, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Entries) != 1 || !result.Truncated {
		t.Fatalf("entries=%d truncated=%v", len(result.Entries), result.Truncated)
	}

	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(filepath.Join(root, "a"), link); err != nil {
		t.Skip("symlinks are unavailable")
	}
	resolved, err := browser.Browse(context.Background(), link, false)
	if err != nil {
		t.Fatal(err)
	}
	target, err := filepath.EvalSymlinks(link)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.Path != target {
		t.Fatalf("resolved path=%q wanted %q", resolved.Path, target)
	}
}

func TestBrowseCanceled(t *testing.T) {
	root := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	browser := &Browser{HomeDir: func() (string, error) { return root, nil }}
	if _, err := browser.Browse(ctx, root, false); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled: %v", err)
	}
}
