package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
)

func TestListAndReadFiles(t *testing.T) {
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

	if err := os.Mkdir(filepath.Join(repoPath, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoPath, "src", "main.go"), []byte("package main\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	listing, err := service.ListFiles(context.Background(), worktreeID, "", fsx.ListOptions{})
	if err != nil {
		t.Fatalf("ListFiles: %v", err)
	}
	if len(listing.Entries) == 0 {
		t.Fatal("ListFiles returned no entries")
	}
	found := map[string]bool{}
	for _, entry := range listing.Entries {
		found[entry.Name] = entry.Kind == fsx.KindDirectory
	}
	if !found["src"] {
		t.Fatalf("src directory missing from %+v", listing.Entries)
	}
	if _, ok := found["README.md"]; !ok {
		t.Fatalf("README.md missing from %+v", listing.Entries)
	}

	content, err := service.ReadFile(context.Background(), worktreeID, "README.md")
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if string(content.Data) != "hello\n" || content.Binary || content.TooLarge {
		t.Fatalf("content = %+v", content)
	}

	if _, err := service.ReadFile(context.Background(), worktreeID, "../outside"); err == nil {
		t.Fatal("ReadFile outside the worktree succeeded")
	}
}

func TestReadFileReportsBinaryAndTooLarge(t *testing.T) {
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

	if err := os.WriteFile(filepath.Join(repoPath, "blob.bin"), []byte{0, 1, 2}, 0o644); err != nil {
		t.Fatal(err)
	}
	binary, err := service.ReadFile(context.Background(), worktreeID, "blob.bin")
	if err != nil {
		t.Fatalf("ReadFile binary: %v", err)
	}
	if !binary.Binary || binary.Data != nil {
		t.Fatalf("binary = %+v", binary)
	}

	large := make([]byte, 2*1024*1024+1)
	for i := range large {
		large[i] = 'a'
	}
	if err := os.WriteFile(filepath.Join(repoPath, "large.txt"), large, 0o644); err != nil {
		t.Fatal(err)
	}
	tooLarge, err := service.ReadFile(context.Background(), worktreeID, "large.txt")
	if err != nil {
		t.Fatalf("ReadFile large: %v", err)
	}
	if !tooLarge.TooLarge || tooLarge.Data != nil {
		t.Fatalf("large = %+v", tooLarge)
	}
}

func TestReadFileUnknownWorktree(t *testing.T) {
	service, _ := newTestService(t)
	_, err := service.ReadFile(context.Background(), "wt_missing", "README.md")
	if !errors.Is(err, ErrWorktreeNotFound) {
		t.Fatalf("ReadFile = %v, want ErrWorktreeNotFound", err)
	}
}

func fileTestWorktree(t *testing.T) (*Service, string) {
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
	return service, worktrees[0].ID
}

func TestReadFilePreview(t *testing.T) {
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

	png := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00}
	if err := os.WriteFile(filepath.Join(repoPath, "image.png"), png, 0o644); err != nil {
		t.Fatal(err)
	}
	preview, err := service.ReadFilePreview(context.Background(), worktreeID, "image.png")
	if err != nil {
		t.Fatalf("ReadFilePreview: %v", err)
	}
	if string(preview.Data) != string(png) || preview.Size != int64(len(png)) || preview.ETag == "" {
		t.Fatalf("preview = %+v", preview)
	}

	for name, data := range map[string][]byte{
		"logo.svg": []byte("<svg/>"),
		"bad.png":  []byte("not a png"),
	} {
		if err := os.WriteFile(filepath.Join(repoPath, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := service.ReadFilePreview(context.Background(), worktreeID, name); !errors.Is(err, ErrUnsupportedImage) {
			t.Errorf("ReadFilePreview(%s) = %v, want ErrUnsupportedImage", name, err)
		}
	}

	large := make([]byte, imagex.MaxPreviewBytes+1)
	copy(large, png)
	if err := os.WriteFile(filepath.Join(repoPath, "large.png"), large, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.ReadFilePreview(context.Background(), worktreeID, "large.png"); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("large preview = %v, want ErrFileTooLarge", err)
	}
	if _, err := service.ReadFilePreview(context.Background(), "wt_missing", "image.png"); !errors.Is(err, ErrWorktreeNotFound) {
		t.Fatalf("unknown worktree = %v, want ErrWorktreeNotFound", err)
	}
}

func TestReadFileRange(t *testing.T) {
	service, worktreeID := fileTestWorktree(t)
	ctx := context.Background()

	rangeRead, err := service.ReadFileRange(ctx, worktreeID, "README.md", 0, 5)
	if err != nil {
		t.Fatalf("ReadFileRange: %v", err)
	}
	if string(rangeRead.Data) != "hello" || rangeRead.Size != 6 || rangeRead.EOF || rangeRead.ETag == "" {
		t.Fatalf("range = %+v", rangeRead)
	}

	tail, err := service.ReadFileRange(ctx, worktreeID, "README.md", 3, 100)
	if err != nil || string(tail.Data) != "lo\n" || !tail.EOF {
		t.Fatalf("tail = %+v, %v", tail, err)
	}

	if _, err := service.ReadFileRange(ctx, worktreeID, "README.md", 0, maxFileRangeBytes+1); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("over cap = %v, want ErrFileTooLarge", err)
	}
	if _, err := service.ReadFileRange(ctx, "wt_missing", "README.md", 0, 5); !errors.Is(err, ErrWorktreeNotFound) {
		t.Fatalf("unknown worktree = %v, want ErrWorktreeNotFound", err)
	}
	if _, err := service.ReadFileRange(ctx, worktreeID, "README.md", -1, 5); !errors.Is(err, fsx.ErrInvalidArgument) {
		t.Fatalf("negative offset = %v, want ErrInvalidArgument", err)
	}
}

func TestWriteFilePreconditions(t *testing.T) {
	service, worktreeID := fileTestWorktree(t)
	ctx := context.Background()

	content, err := service.ReadFile(ctx, worktreeID, "README.md")
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	written, err := service.WriteFile(ctx, worktreeID, "README.md", []byte("updated\n"), fsx.WriteOptions{
		Precondition: fsx.WriteMatch, ExpectedETag: content.ETag,
	})
	if err != nil {
		t.Fatalf("WriteFile match: %v", err)
	}
	if written.Size != int64(len("updated\n")) || written.ETag == "" {
		t.Fatalf("write result = %+v", written)
	}
	read, err := service.ReadFile(ctx, worktreeID, "README.md")
	if err != nil || string(read.Data) != "updated\n" {
		t.Fatalf("read after write = %+v, err = %v", read, err)
	}

	_, err = service.WriteFile(ctx, worktreeID, "README.md", []byte("stale\n"), fsx.WriteOptions{
		Precondition: fsx.WriteMatch, ExpectedETag: content.ETag,
	})
	var conflict *fsx.ConflictError
	if !errors.As(err, &conflict) || conflict.CurrentETag != written.ETag || conflict.Missing {
		t.Fatalf("stale write = %v, want ConflictError with current etag", err)
	}

	if _, err := service.WriteFile(ctx, worktreeID, "README.md", []byte("x"), fsx.WriteOptions{
		Precondition: fsx.WriteCreate,
	}); !errors.As(err, &conflict) {
		t.Fatalf("create on existing = %v, want conflict", err)
	}

	if _, err := service.WriteFile(ctx, worktreeID, "new.txt", []byte("new\n"), fsx.WriteOptions{
		Precondition: fsx.WriteCreate,
	}); err != nil {
		t.Fatalf("create new file: %v", err)
	}

	tooLarge := make([]byte, maxFileTextBytes+1)
	if _, err := service.WriteFile(ctx, worktreeID, "big.txt", tooLarge, fsx.WriteOptions{}); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("oversized write = %v, want ErrFileTooLarge", err)
	}
}

func TestFileMutations(t *testing.T) {
	service, worktreeID := fileTestWorktree(t)
	ctx := context.Background()

	if _, err := service.CreateFile(ctx, worktreeID, "src", fsx.KindDirectory); err != nil {
		t.Fatalf("create directory: %v", err)
	}
	created, err := service.CreateFile(ctx, worktreeID, "src/main.go", fsx.KindFile)
	if err != nil {
		t.Fatalf("create file: %v", err)
	}
	if created.Kind != fsx.KindFile {
		t.Fatalf("created = %+v", created)
	}
	if stat, err := service.StatFile(ctx, worktreeID, "src/main.go"); err != nil || stat.Kind != fsx.KindFile {
		t.Fatalf("stat = %+v, err = %v", stat, err)
	}
	if err := service.RenameFile(ctx, worktreeID, "src/main.go", "src/app.go"); err != nil {
		t.Fatalf("rename: %v", err)
	}
	if _, err := service.CopyFiles(ctx, worktreeID, [][2]string{{"src/app.go", "src/copy.go"}}); err != nil {
		t.Fatalf("copy: %v", err)
	}
	results, err := service.MoveFiles(ctx, worktreeID, [][2]string{
		{"src/copy.go", "copy.go"},
		{"copy.go", "copy.go"},
	})
	if err != nil {
		t.Fatalf("move: %v", err)
	}
	if len(results) != 2 || results[0].Err != nil || !results[1].Skipped {
		t.Fatalf("move results = %+v", results)
	}

	paths, err := service.CopyFilePaths(ctx, worktreeID, []string{"src/app.go"}, true)
	if err != nil || len(paths) != 1 || paths[0] != "src/app.go" {
		t.Fatalf("relative paths = %+v, err = %v", paths, err)
	}
	paths, err = service.CopyFilePaths(ctx, worktreeID, []string{"src/app.go"}, false)
	if err != nil || len(paths) != 1 || !filepath.IsAbs(paths[0]) {
		t.Fatalf("absolute paths = %+v, err = %v", paths, err)
	}
	if _, err := service.CopyFilePaths(ctx, worktreeID, []string{"../escape"}, true); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("escape path = %v, want ErrInvalidRequest", err)
	}

	removed, err := service.RemoveFiles(ctx, worktreeID, []string{"src/app.go", "src", "copy.go"}, false)
	if err != nil {
		t.Fatalf("remove: %v", err)
	}
	if len(removed) != 2 {
		t.Fatalf("remove results = %+v, want parent collapse", removed)
	}
	if _, err := service.RemoveFiles(ctx, worktreeID, []string{"missing.txt"}, true); err != nil {
		t.Fatalf("missing remove with missingOK: %v", err)
	}
	if _, err := service.RemoveFiles(ctx, worktreeID, []string{""}, false); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("root remove = %v, want ErrInvalidRequest", err)
	}
}
