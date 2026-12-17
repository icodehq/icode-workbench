package workspace

import (
	"context"
	"errors"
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

	index, err := service.FileIndex(context.Background(), worktreeID, FileIndexRequest{IncludeIgnored: true, IncludeDotfiles: true})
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
	index, err = service.FileIndex(context.Background(), worktreeID, FileIndexRequest{IncludeIgnored: true, IncludeDotfiles: true})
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

	if _, err := service.WriteFile(context.Background(), worktreeID, ".gitignore", []byte("*.log\n"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("WriteFile .gitignore: %v", err)
	}
	for _, name := range []string{".hidden.txt", "ignored.log"} {
		if err := os.WriteFile(filepath.Join(repoPath, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	filtered, err := service.FileIndex(context.Background(), worktreeID, FileIndexRequest{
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

func setupFileIndexWorktree(t *testing.T) (*Service, string, string) {
	t.Helper()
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
	return service, worktrees[0].ID, repoPath
}

func TestFileIndexQueryFiltersByTokensScopeAndLimit(t *testing.T) {
	service, worktreeID, repoPath := setupFileIndexWorktree(t)
	for _, path := range []string{"src/components/Button.tsx", "src/components/Input.tsx", "docs/button.md", "foo.txt", "a/b/foo.txt"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(repoPath, filepath.FromSlash(path))), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(repoPath, filepath.FromSlash(path)), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	base := FileIndexRequest{IncludeIgnored: true, IncludeDotfiles: true}
	index, err := service.FileIndex(context.Background(), worktreeID, base)
	if err != nil {
		t.Fatalf("FileIndex: %v", err)
	}
	if index.Filtered || index.Revision == "" || index.BuiltAt == 0 || index.Total != 6 {
		t.Fatalf("base index = %+v", index)
	}

	query := base
	query.Query = "button"
	filtered, err := service.FileIndex(context.Background(), worktreeID, query)
	if err != nil {
		t.Fatalf("query: %v", err)
	}
	if !filtered.Filtered || filtered.Total != 2 || filtered.Truncated || filtered.IndexTruncated {
		t.Fatalf("filtered = %+v", filtered)
	}
	want := map[string]bool{"src/components/Button.tsx": true, "docs/button.md": true}
	if len(filtered.Paths) != 2 || !want[filtered.Paths[0]] || !want[filtered.Paths[1]] {
		t.Fatalf("filtered paths = %v", filtered.Paths)
	}

	allTokens := base
	allTokens.Query = "src button"
	tokenIndex, err := service.FileIndex(context.Background(), worktreeID, allTokens)
	if err != nil || len(tokenIndex.Paths) != 1 || tokenIndex.Paths[0] != "src/components/Button.tsx" {
		t.Fatalf("token index = %+v, %v", tokenIndex, err)
	}

	scoped := base
	scoped.Query = "button"
	scoped.Scope = "src/components"
	scopeIndex, err := service.FileIndex(context.Background(), worktreeID, scoped)
	if err != nil || len(scopeIndex.Paths) != 1 || scopeIndex.Paths[0] != "src/components/Button.tsx" || scopeIndex.Total != 1 {
		t.Fatalf("scope index = %+v, %v", scopeIndex, err)
	}

	limited := base
	limited.Query = "components"
	limited.Limit = 1
	// Both matches live at the same depth; the result is capped and reported.
	limitedIndex, err := service.FileIndex(context.Background(), worktreeID, limited)
	if err != nil || len(limitedIndex.Paths) != 1 || limitedIndex.Total != 2 || !limitedIndex.Truncated || limitedIndex.IndexTruncated {
		t.Fatalf("limited index = %+v, %v", limitedIndex, err)
	}

	shallow := base
	shallow.Query = "foo"
	shallow.Limit = 1
	shallowIndex, err := service.FileIndex(context.Background(), worktreeID, shallow)
	if err != nil || len(shallowIndex.Paths) != 1 || shallowIndex.Paths[0] != "foo.txt" || shallowIndex.Total != 2 {
		t.Fatalf("shallow index = %+v, %v", shallowIndex, err)
	}

	badScope := base
	badScope.Query = "button"
	badScope.Scope = "../outside"
	if _, err := service.FileIndex(context.Background(), worktreeID, badScope); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("bad scope err = %v", err)
	}
	badLimit := base
	badLimit.Query = "button"
	badLimit.Limit = -1
	if _, err := service.FileIndex(context.Background(), worktreeID, badLimit); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("bad limit err = %v", err)
	}
}

func TestFileIndexIncrementalMutations(t *testing.T) {
	service, worktreeID, repoPath := setupFileIndexWorktree(t)
	ctx := context.Background()
	for path, body := range map[string]string{"src/main.go": "x", "docs/a.md": "y"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(repoPath, filepath.FromSlash(path))), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(repoPath, filepath.FromSlash(path)), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	base := FileIndexRequest{IncludeIgnored: true, IncludeDotfiles: true}
	first, err := service.FileIndex(ctx, worktreeID, base)
	if err != nil || len(first.Paths) != 3 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	hasPath := func(req FileIndexRequest, want string) bool {
		t.Helper()
		index, err := service.FileIndex(ctx, worktreeID, req)
		if err != nil {
			t.Fatalf("FileIndex(%+v): %v", req, err)
		}
		for _, path := range index.Paths {
			if path == want {
				return true
			}
		}
		return false
	}

	if _, err := service.WriteFile(ctx, worktreeID, "new.txt", []byte("n"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if !hasPath(base, "new.txt") {
		t.Fatal("new.txt missing after incremental write")
	}
	if _, err := service.CreateFile(ctx, worktreeID, "lib", fsx.KindDirectory); err != nil {
		t.Fatalf("CreateFile dir: %v", err)
	}
	if _, err := service.WriteFile(ctx, worktreeID, "lib/util.go", []byte("u"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("WriteFile nested: %v", err)
	}
	if !hasPath(base, "lib/util.go") {
		t.Fatal("lib/util.go missing after directory add")
	}
	if err := service.RenameFile(ctx, worktreeID, "lib/util.go", "lib/helper.go"); err != nil {
		t.Fatalf("RenameFile: %v", err)
	}
	if hasPath(base, "lib/util.go") || !hasPath(base, "lib/helper.go") {
		t.Fatal("file rename was not patched incrementally")
	}
	if err := service.RenameFile(ctx, worktreeID, "lib", "pkg"); err != nil {
		t.Fatalf("RenameFile dir: %v", err)
	}
	if hasPath(base, "lib/helper.go") || !hasPath(base, "pkg/helper.go") {
		t.Fatal("directory rename was not patched incrementally")
	}
	if _, err := service.CopyFiles(ctx, worktreeID, [][2]string{{"src/main.go", "src/copy.go"}}); err != nil {
		t.Fatalf("CopyFiles: %v", err)
	}
	if !hasPath(base, "src/copy.go") {
		t.Fatal("copy missing after incremental patch")
	}
	if _, err := service.RemoveFiles(ctx, worktreeID, []string{"pkg"}, false); err != nil {
		t.Fatalf("RemoveFiles: %v", err)
	}
	if hasPath(base, "pkg/helper.go") {
		t.Fatal("removed directory still indexed")
	}
	// A directory replaced by a file with the same name, then removed again.
	if _, err := service.RemoveFiles(ctx, worktreeID, []string{"docs"}, false); err != nil {
		t.Fatalf("RemoveFiles docs: %v", err)
	}
	if _, err := service.WriteFile(ctx, worktreeID, "docs", []byte("f"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("WriteFile docs: %v", err)
	}
	if !hasPath(base, "docs") {
		t.Fatal("file replacing a directory missing from index")
	}
	if _, err := service.RemoveFiles(ctx, worktreeID, []string{"docs"}, false); err != nil {
		t.Fatalf("RemoveFiles docs file: %v", err)
	}
	if hasPath(base, "docs") {
		t.Fatal("replacement file still indexed after removal")
	}

	// An external write plus the watcher's invalidation path patches too.
	if err := os.WriteFile(filepath.Join(repoPath, "external.txt"), []byte("e"), 0o644); err != nil {
		t.Fatal(err)
	}
	handle, err := service.files.Open(repoPath)
	if err != nil {
		t.Fatal(err)
	}
	handle.Invalidate("external.txt")
	if err := handle.Close(); err != nil {
		t.Fatal(err)
	}
	if !hasPath(base, "external.txt") {
		t.Fatal("external.txt missing after watcher-style invalidation")
	}

	// Force revalidation sees an unwatched external file.
	if err := os.WriteFile(filepath.Join(repoPath, "unwatched.txt"), []byte("u"), 0o644); err != nil {
		t.Fatal(err)
	}
	force := base
	force.Force = true
	if !hasPath(force, "unwatched.txt") {
		t.Fatal("forced revalidation missed unwatched file")
	}
}

func TestFileIndexGitignoreWriteRebuilds(t *testing.T) {
	service, worktreeID, repoPath := setupFileIndexWorktree(t)
	ctx := context.Background()
	for _, name := range []string{"keep.txt", "ignored.log"} {
		if err := os.WriteFile(filepath.Join(repoPath, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	req := FileIndexRequest{IncludeIgnored: false, IncludeDotfiles: false}
	before, err := service.FileIndex(ctx, worktreeID, req)
	if err != nil || len(before.Paths) != 3 {
		t.Fatalf("before = %+v, %v", before, err)
	}
	if _, err := service.WriteFile(ctx, worktreeID, ".gitignore", []byte("*.log\n"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("write .gitignore: %v", err)
	}
	hidden, err := service.FileIndex(ctx, worktreeID, req)
	if err != nil || len(hidden.Paths) != 2 {
		t.Fatalf("hidden = %+v, %v", hidden, err)
	}
	for _, path := range hidden.Paths {
		if path == "ignored.log" || path == ".gitignore" {
			t.Fatalf("hidden index leaked %s: %v", path, hidden.Paths)
		}
	}
	if _, err := service.WriteFile(ctx, worktreeID, ".gitignore", []byte("# none\n"), fsx.WriteOptions{}); err != nil {
		t.Fatalf("rewrite .gitignore: %v", err)
	}
	shown, err := service.FileIndex(ctx, worktreeID, req)
	if err != nil || len(shown.Paths) != 3 {
		t.Fatalf("shown = %+v, %v", shown, err)
	}
}
