package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
)

func TestFileIndexWalksAndSkipsHeavyDirs(t *testing.T) {
	service, store := newTestService(t)
	repoPath := initRepo(t)
	view, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatalf("AddRepository: %v", err)
	}
	worktrees, err := store.Worktrees().ListByRepo(context.Background(), view.ID)
	if err != nil || len(worktrees) != 1 {
		t.Fatalf("worktrees = %+v, err = %v", worktrees, err)
	}
	worktreeID := worktrees[0].ID
	for _, dir := range []string{"src/deep", "node_modules/pkg", "dist"} {
		if err := os.MkdirAll(filepath.Join(repoPath, filepath.FromSlash(dir)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for path, body := range map[string]string{
		"src/main.go":               "package main\n",
		"src/deep/file.ts":          "export {}\n",
		"node_modules/pkg/index.js": "module.exports = {}\n",
		"dist/out.js":               "console.log(1)\n",
	} {
		if err := os.WriteFile(filepath.Join(repoPath, filepath.FromSlash(path)), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	index, err := service.FileIndex(context.Background(), worktreeID, fsx.ListOptions{IncludeIgnored: true, IncludeDotfiles: true})
	if err != nil {
		t.Fatalf("FileIndex: %v", err)
	}
	if index.BuiltAt == 0 || index.Truncated {
		t.Fatalf("index metadata = %+v", index)
	}
	found := make(map[string]bool, len(index.Paths))
	for _, path := range index.Paths {
		found[path] = true
	}
	for _, want := range []string{"src/main.go", "src/deep/file.ts"} {
		if !found[want] {
			t.Fatalf("%s missing from %+v", want, index.Paths)
		}
	}
	for _, unwanted := range []string{"node_modules/pkg/index.js", "dist/out.js"} {
		if found[unwanted] {
			t.Fatalf("%s should be skipped: %+v", unwanted, index.Paths)
		}
	}

	if _, err := service.WriteFile(context.Background(), worktreeID, "new.txt", []byte("x"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	index, err = service.FileIndex(context.Background(), worktreeID, fsx.ListOptions{IncludeIgnored: true, IncludeDotfiles: true})
	if err != nil {
		t.Fatalf("FileIndex after write: %v", err)
	}
	found = make(map[string]bool, len(index.Paths))
	for _, path := range index.Paths {
		found[path] = true
	}
	if !found["new.txt"] {
		t.Fatalf("new.txt missing after invalidation: %+v", index.Paths)
	}

	if err := os.WriteFile(filepath.Join(repoPath, ".gitignore"), []byte("*.log\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".hidden.txt", "ignored.log"} {
		if err := os.WriteFile(filepath.Join(repoPath, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	filtered, err := service.FileIndex(context.Background(), worktreeID, fsx.ListOptions{
		IncludeIgnored: false, IncludeDotfiles: false,
	})
	if err != nil {
		t.Fatalf("FileIndex filtered: %v", err)
	}
	found = make(map[string]bool, len(filtered.Paths))
	for _, path := range filtered.Paths {
		found[path] = true
	}
	if !found["src/main.go"] {
		t.Fatalf("visible file missing from filtered index: %+v", filtered.Paths)
	}
	for _, unwanted := range []string{".hidden.txt", ".gitignore", "ignored.log"} {
		if found[unwanted] {
			t.Fatalf("%s should be hidden from filtered index: %+v", unwanted, filtered.Paths)
		}
	}
}
