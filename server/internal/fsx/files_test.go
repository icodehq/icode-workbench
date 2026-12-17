package fsx

import (
	"context"
	"errors"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func newTestWorkspace(t *testing.T, opts Options) (*Workspace, string) {
	t.Helper()
	root := t.TempDir()
	engine, err := New(opts)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	workspace, err := engine.Open(root)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		_ = workspace.Close()
		_ = engine.Close()
	})
	return workspace, root
}

func TestOpenSharedAndClose(t *testing.T) {
	root := t.TempDir()
	engine, err := New(Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	first, err := engine.Open(root)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	second, err := engine.Open(root)
	if err != nil {
		t.Fatalf("second Open: %v", err)
	}
	if first.root() != second.root() {
		t.Fatal("handles for the same root did not share *os.Root")
	}
	if _, err := first.Write(context.Background(), "a.txt", []byte("one"), WriteOptions{}); err != nil {
		t.Fatalf("Write: %v", err)
	}
	content, err := second.Read(context.Background(), "a.txt")
	if err != nil || string(content.Data) != "one" {
		t.Fatalf("Read via second handle = %q, %v", content.Data, err)
	}
	if err := first.Close(); err != nil {
		t.Fatalf("first Close: %v", err)
	}
	if _, err := second.Read(context.Background(), "a.txt"); err != nil {
		t.Fatalf("second handle stopped working: %v", err)
	}
	if err := second.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if _, err := second.Read(context.Background(), "a.txt"); !errors.Is(err, ErrWorkspaceClosed) {
		t.Fatalf("Read after close = %v, want ErrWorkspaceClosed", err)
	}
	if err := engine.Close(); err != nil {
		t.Fatalf("Engine.Close: %v", err)
	}
	if _, err := engine.Open(root); !errors.Is(err, ErrEngineClosed) {
		t.Fatalf("Open after Engine.Close = %v, want ErrEngineClosed", err)
	}
}

func TestOpenCaseAlias(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		t.Skip("case-insensitive volume test")
	}
	root := t.TempDir()
	engine, err := New(Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer engine.Close()
	first, err := engine.Open(root)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer first.Close()
	alias := strings.ToUpper(root)
	second, err := engine.Open(alias)
	if err != nil {
		t.Skipf("case alias is not resolvable on this volume: %v", err)
	}
	defer second.Close()
	if first.root() != second.root() {
		t.Fatal("case-variant paths opened separate workspaces")
	}
}

func TestList(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	mustWrite(t, root, "a.txt", "a")
	mustWrite(t, root, "B.txt", "bb")
	mustWrite(t, root, "dir/nested.txt", "c")
	if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatalf("mkdir .git: %v", err)
	}
	if err := os.Symlink("a.txt", filepath.Join(root, "link")); err == nil {
		defer os.Remove(filepath.Join(root, "link"))
	}

	listing, err := workspace.List(context.Background(), "")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var names []string
	for _, entry := range listing.Entries {
		names = append(names, entry.Name)
	}
	want := []string{"dir", "a.txt", "B.txt"}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("entries = %v, want %v", names, want)
	}
	for _, entry := range listing.Entries {
		if entry.Name == "dir" {
			if entry.Kind != KindDirectory || entry.Size != nil {
				t.Fatalf("dir entry = %+v", entry)
			}
		} else if entry.Kind != KindFile || entry.Size == nil {
			t.Fatalf("file entry = %+v", entry)
		}
	}
	git, err := workspace.List(context.Background(), ".git")
	if err != nil || len(git.Entries) != 0 {
		t.Fatalf(".git listing = %+v, %v", git, err)
	}
}

func TestListTruncation(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{MaxListEntries: 2})
	mustWrite(t, root, "a.txt", "a")
	mustWrite(t, root, "b.txt", "b")
	mustWrite(t, root, "c.txt", "c")
	listing, err := workspace.List(context.Background(), "")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(listing.Entries) != 2 || !listing.Truncated {
		t.Fatalf("listing = %+v", listing)
	}
}

func TestReadAndStat(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{MaxReadBytes: 4})
	mustWrite(t, root, "text.txt", "hi\n")
	content, err := workspace.Read(context.Background(), "text.txt")
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if string(content.Data) != "hi\n" || content.MissingTrailingNewline || !strings.HasPrefix(content.ETag, "sha256:") {
		t.Fatalf("content = %+v", content)
	}
	stat, err := workspace.Stat(context.Background(), "text.txt")
	if err != nil || stat.ETag != content.ETag {
		t.Fatalf("stat = %+v, %v; read etag %q", stat, err, content.ETag)
	}

	mustWrite(t, root, "nonewline.txt", "x")
	nonewline, err := workspace.Read(context.Background(), "nonewline.txt")
	if err != nil || !nonewline.MissingTrailingNewline {
		t.Fatalf("nonewline = %+v, %v", nonewline, err)
	}
	mustWrite(t, root, "empty.txt", "")
	empty, err := workspace.Read(context.Background(), "empty.txt")
	if err != nil || empty.MissingTrailingNewline {
		t.Fatalf("empty = %+v, %v", empty, err)
	}

	if err := os.WriteFile(filepath.Join(root, "binary.bin"), []byte{'a', 0, 'b'}, 0o644); err != nil {
		t.Fatalf("write binary: %v", err)
	}
	binary, err := workspace.Read(context.Background(), "binary.bin")
	if err != nil || !binary.Binary || len(binary.Data) != 0 {
		t.Fatalf("binary = %+v, %v", binary, err)
	}

	mustWrite(t, root, "large.txt", "abcdef")
	large, err := workspace.Read(context.Background(), "large.txt")
	if err != nil || !large.TooLarge || len(large.Data) != 0 || !strings.HasPrefix(large.ETag, "stat:") {
		t.Fatalf("large = %+v, %v", large, err)
	}

	if _, err := workspace.Read(context.Background(), ""); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("Read root = %v", err)
	}
	if _, err := workspace.Read(context.Background(), "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Read missing = %v", err)
	}
	if _, err := workspace.Read(context.Background(), "dir"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Read dir = %v", err)
	}
	if err := os.Mkdir(filepath.Join(root, "dir"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := workspace.Read(context.Background(), "dir"); !errors.Is(err, ErrNotFile) {
		t.Fatalf("Read directory = %v, want ErrNotFile", err)
	}
	rootStat, err := workspace.Stat(context.Background(), "")
	if err != nil || rootStat.Kind != KindDirectory {
		t.Fatalf("root stat = %+v, %v", rootStat, err)
	}
}

func TestWritePreconditions(t *testing.T) {
	workspace, _ := newTestWorkspace(t, Options{})
	ctx := context.Background()
	result, err := workspace.Write(ctx, "a.txt", []byte("one"), WriteOptions{})
	if err != nil || result.Size != 3 || !strings.HasPrefix(result.ETag, "sha256:") {
		t.Fatalf("Write = %+v, %v", result, err)
	}
	content, err := workspace.Read(ctx, "a.txt")
	if err != nil {
		t.Fatalf("Read: %v", err)
	}

	if _, err := workspace.Write(ctx, "a.txt", []byte("x"), WriteOptions{Precondition: WriteCreate}); !errors.Is(err, ErrChangedOnDisk) {
		t.Fatalf("WriteCreate existing = %v, want ErrChangedOnDisk", err)
	}
	if _, err := workspace.Write(ctx, "a.txt", []byte("two"), WriteOptions{
		Precondition: WriteMatch, ExpectedETag: content.ETag,
	}); err != nil {
		t.Fatalf("WriteMatch: %v", err)
	}
	_, err = workspace.Write(ctx, "a.txt", []byte("three"), WriteOptions{
		Precondition: WriteMatch, ExpectedETag: content.ETag,
	})
	if !errors.Is(err, ErrChangedOnDisk) {
		t.Fatalf("stale WriteMatch = %v, want ErrChangedOnDisk", err)
	}
	var conflict *ConflictError
	if !errors.As(err, &conflict) || conflict.CurrentETag == "" {
		t.Fatalf("conflict = %+v", conflict)
	}
	_, err = workspace.Write(ctx, "missing.txt", []byte("x"), WriteOptions{
		Precondition: WriteMatch, ExpectedETag: content.ETag,
	})
	if !errors.Is(err, ErrChangedOnDisk) {
		t.Fatalf("missing WriteMatch = %v", err)
	}
	var missing *ConflictError
	if !errors.As(err, &missing) || !missing.Missing {
		t.Fatalf("missing conflict = %+v", missing)
	}

	if err := os.Mkdir(filepath.Join(workspace.Root(), "adir"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := workspace.Write(ctx, "adir", []byte("x"), WriteOptions{}); !errors.Is(err, ErrNotFile) {
		t.Fatalf("write to directory = %v, want ErrNotFile", err)
	}
}

func TestWriteSerializesAndLeavesNoTemp(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(value string) {
			defer wg.Done()
			if _, err := workspace.Write(ctx, "a.txt", []byte(value), WriteOptions{}); err != nil {
				t.Errorf("Write: %v", err)
			}
		}(strings.Repeat("x", i+1))
	}
	wg.Wait()
	content, err := workspace.Read(ctx, "a.txt")
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if len(content.Data) < 1 || len(content.Data) > 8 {
		t.Fatalf("content length = %d", len(content.Data))
	}
	matches, err := filepath.Glob(filepath.Join(root, "*.icode-write-*"))
	if err != nil {
		t.Fatalf("Glob: %v", err)
	}
	if len(matches) != 0 {
		t.Fatalf("temp files left behind: %v", matches)
	}
}

func TestWriteRejectsSymlink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation needs privileges on Windows")
	}
	workspace, root := newTestWorkspace(t, Options{})
	if err := os.WriteFile(filepath.Join(root, "target.txt"), []byte("x"), 0o644); err != nil {
		t.Fatalf("write target: %v", err)
	}
	if err := os.Symlink("target.txt", filepath.Join(root, "link.txt")); err != nil {
		t.Skipf("symlink: %v", err)
	}
	if _, err := workspace.Write(context.Background(), "link.txt", []byte("y"), WriteOptions{}); !errors.Is(err, ErrSymlink) {
		t.Fatalf("Write symlink = %v, want ErrSymlink", err)
	}
}

func TestCreateRenameRemove(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	if _, err := workspace.Create(ctx, "dir", KindDirectory); err != nil {
		t.Fatalf("Create dir: %v", err)
	}
	if _, err := workspace.Create(ctx, "file.txt", KindFile); err != nil {
		t.Fatalf("Create file: %v", err)
	}
	if _, err := workspace.Create(ctx, "file.txt", KindFile); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("Create existing = %v", err)
	}
	if _, err := workspace.Create(ctx, "missing/file", KindFile); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Create missing parent = %v", err)
	}
	if err := workspace.Rename(ctx, "file.txt", "renamed.txt"); err != nil {
		t.Fatalf("Rename: %v", err)
	}
	if err := workspace.Rename(ctx, "renamed.txt", "dir"); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("Rename collision = %v", err)
	}
	if err := workspace.Rename(ctx, "dir", "dir/child"); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("Rename into self = %v", err)
	}
	if err := workspace.Remove(ctx, "renamed.txt", RemoveOptions{}); err != nil {
		t.Fatalf("Remove file: %v", err)
	}
	if err := workspace.Remove(ctx, "renamed.txt", RemoveOptions{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Remove missing = %v", err)
	}
	if err := workspace.Remove(ctx, "renamed.txt", RemoveOptions{MissingOK: true}); err != nil {
		t.Fatalf("Remove missing MissingOK: %v", err)
	}
	mustWrite(t, root, "dir/child.txt", "x")
	if err := workspace.Remove(ctx, "dir", RemoveOptions{}); !errors.Is(err, ErrNotEmpty) {
		t.Fatalf("Remove non-empty = %v, want ErrNotEmpty", err)
	}
	if err := workspace.Remove(ctx, "dir", RemoveOptions{Recursive: true}); err != nil {
		t.Fatalf("Remove recursive: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "dir")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("dir still exists: %v", err)
	}
}

func TestCopy(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "dir/a.txt", "a")
	mustWrite(t, root, "dir/sub/b.txt", "b")
	if err := workspace.Copy(ctx, "dir", "copy", CopyOptions{}); err != nil {
		t.Fatalf("Copy: %v", err)
	}
	for _, path := range []string{"copy/a.txt", "copy/sub/b.txt"} {
		if _, err := workspace.Stat(ctx, path); err != nil {
			t.Fatalf("copied %s: %v", path, err)
		}
	}
	if err := workspace.Copy(ctx, "dir", "copy", CopyOptions{}); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("Copy existing = %v", err)
	}
	if err := workspace.Copy(ctx, "dir", "dir/inside", CopyOptions{}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("Copy into self = %v", err)
	}
	if err := workspace.Copy(ctx, "dir", "dir", CopyOptions{}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("Copy onto self = %v", err)
	}
}

func TestCopySymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation needs privileges on Windows")
	}
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "target.txt", "content")
	if err := os.Symlink("target.txt", filepath.Join(root, "link.txt")); err != nil {
		t.Skipf("symlink: %v", err)
	}
	if err := workspace.Copy(ctx, "link.txt", "link-copy.txt", CopyOptions{}); err != nil {
		t.Fatalf("Copy link: %v", err)
	}
	link, err := os.Readlink(filepath.Join(root, "link-copy.txt"))
	if err != nil || link != "target.txt" {
		t.Fatalf("copied link = %q, %v", link, err)
	}
	if err := workspace.Copy(ctx, "link.txt", "link-follow.txt", CopyOptions{FollowSymlinks: true}); err != nil {
		t.Fatalf("Copy follow: %v", err)
	}
	content, err := workspace.Read(ctx, "link-follow.txt")
	if err != nil || string(content.Data) != "content" {
		t.Fatalf("followed copy = %q, %v", content.Data, err)
	}
}

func TestReadLimited(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	payload := []byte{'a', 0, 'b', 'c'}
	if err := os.WriteFile(filepath.Join(root, "image.png"), payload, 0o644); err != nil {
		t.Fatalf("write image: %v", err)
	}

	content, err := workspace.ReadLimited(context.Background(), "image.png", 8)
	if err != nil {
		t.Fatalf("ReadLimited: %v", err)
	}
	if string(content.Data) != string(payload) || content.Binary || content.TooLarge {
		t.Fatalf("content = %+v", content)
	}
	if !strings.HasPrefix(content.ETag, "sha256:") || content.Size != int64(len(payload)) {
		t.Fatalf("content metadata = %+v", content)
	}

	tooLarge, err := workspace.ReadLimited(context.Background(), "image.png", 3)
	if err != nil || !tooLarge.TooLarge || len(tooLarge.Data) != 0 || !strings.HasPrefix(tooLarge.ETag, "stat:") {
		t.Fatalf("tooLarge = %+v, %v", tooLarge, err)
	}

	if _, err := workspace.ReadLimited(context.Background(), "image.png", 0); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("zero max = %v", err)
	}
	if _, err := workspace.ReadLimited(context.Background(), "missing.png", 8); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing = %v", err)
	}
	if err := os.Mkdir(filepath.Join(root, "dir"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := workspace.ReadLimited(context.Background(), "dir", 8); !errors.Is(err, ErrNotFile) {
		t.Fatalf("directory = %v, want ErrNotFile", err)
	}
}

func TestReadRange(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	payload := []byte("0123456789")
	if err := os.WriteFile(filepath.Join(root, "range.bin"), payload, 0o644); err != nil {
		t.Fatalf("write range: %v", err)
	}
	ctx := context.Background()

	exact, err := workspace.ReadRange(ctx, "range.bin", 2, 4)
	if err != nil {
		t.Fatalf("ReadRange: %v", err)
	}
	if string(exact.Data) != "2345" || exact.Offset != 2 || exact.Size != 10 || exact.EOF {
		t.Fatalf("exact = %+v", exact)
	}
	if !strings.HasPrefix(exact.ETag, "sha256:") {
		t.Fatalf("exact ETag = %q", exact.ETag)
	}

	tail, err := workspace.ReadRange(ctx, "range.bin", 8, 5)
	if err != nil || string(tail.Data) != "89" || !tail.EOF {
		t.Fatalf("tail = %+v, %v", tail, err)
	}

	whole, err := workspace.ReadRange(ctx, "range.bin", 0, 20)
	if err != nil || string(whole.Data) != string(payload) || !whole.EOF {
		t.Fatalf("whole = %+v, %v", whole, err)
	}

	for _, offset := range []int64{10, 20} {
		past, err := workspace.ReadRange(ctx, "range.bin", offset, 4)
		if err != nil || len(past.Data) != 0 || !past.EOF || past.Size != 10 {
			t.Fatalf("offset %d = %+v, %v", offset, past, err)
		}
	}

	for _, tc := range []struct {
		offset int64
		length int64
	}{
		{-1, 4},
		{0, 0},
		{0, -1},
		{math.MaxInt64, 2},
	} {
		if _, err := workspace.ReadRange(ctx, "range.bin", tc.offset, tc.length); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("range (%d,%d) = %v, want ErrInvalidArgument", tc.offset, tc.length, err)
		}
	}

	if _, err := workspace.ReadRange(ctx, "missing.bin", 0, 3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing = %v", err)
	}
	if err := os.Mkdir(filepath.Join(root, "dir"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := workspace.ReadRange(ctx, "dir", 0, 3); !errors.Is(err, ErrNotFile) {
		t.Fatalf("directory = %v, want ErrNotFile", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := workspace.ReadRange(cancelled, "range.bin", 0, 3); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled = %v", err)
	}
}

func TestContainment(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	if _, err := workspace.Read(ctx, "../outside"); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("traversal = %v", err)
	}
	if runtime.GOOS == "windows" {
		return
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatalf("outside write: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "escape")); err != nil {
		t.Skipf("symlink: %v", err)
	}
	if _, err := workspace.Read(ctx, "escape/secret.txt"); !errors.Is(err, ErrOutsideWorkspace) {
		t.Fatalf("escape read = %v, want ErrOutsideWorkspace", err)
	}
	if _, err := workspace.Stat(ctx, "escape"); !errors.Is(err, ErrOutsideWorkspace) {
		t.Fatalf("escape stat = %v, want ErrOutsideWorkspace", err)
	}
}

func TestIgnoredPolicy(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true},
	})
	ctx := context.Background()
	mustWrite(t, root, ".gitignore", "build/\n*.log\n!keep.log\n")
	if err := os.MkdirAll(filepath.Join(root, "build"), 0o755); err != nil {
		t.Fatalf("mkdir build: %v", err)
	}
	mustWrite(t, root, "build/a.txt", "x")
	mustWrite(t, root, "a.log", "x")
	mustWrite(t, root, "keep.log", "x")
	mustWrite(t, root, "node_modules/x.js", "x")

	if !workspace.Ignored(".git") {
		t.Fatal(".git should be ignored")
	}
	if !workspace.Ignored("build") || !workspace.Ignored("build/a.txt") {
		t.Fatal("build should be ignored through the parent rule")
	}
	if !workspace.Ignored("a.log") {
		t.Fatal("a.log should be ignored")
	}
	if workspace.Ignored("keep.log") {
		t.Fatal("keep.log should be negated")
	}
	if workspace.Ignored("node_modules") || workspace.Ignored("node_modules/x.js") {
		t.Fatal("node_modules is watch-skipped but listable")
	}
	listing, err := workspace.List(ctx, "")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var names []string
	for _, entry := range listing.Entries {
		names = append(names, entry.Name)
	}
	if !containsName(names, "node_modules") || containsName(names, ".git") {
		t.Fatalf("listing = %v", names)
	}

	if err := workspace.UpdateIgnore(IgnoreConfig{RespectGitignore: false}); err != nil {
		t.Fatalf("UpdateIgnore: %v", err)
	}
	if workspace.Ignored("a.log") {
		t.Fatal("a.log should be visible after disabling gitignore")
	}
	if !workspace.Ignored(".git") {
		t.Fatal(".git must stay hidden")
	}
}

func TestListFileAndReadSymlink(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "file.txt", "x")
	if _, err := workspace.List(ctx, "file.txt"); !errors.Is(err, ErrNotDir) {
		t.Fatalf("List file = %v, want ErrNotDir", err)
	}
	if runtime.GOOS == "windows" {
		return
	}
	if err := os.Symlink("file.txt", filepath.Join(root, "link.txt")); err != nil {
		t.Skipf("symlink: %v", err)
	}
	content, err := workspace.Read(ctx, "link.txt")
	if err != nil || string(content.Data) != "x" {
		t.Fatalf("Read symlink = %q, %v", content.Data, err)
	}
	stat, err := workspace.Stat(ctx, "link.txt")
	if err != nil || stat.Kind != KindFile || stat.ResolvedPath != "file.txt" {
		t.Fatalf("Stat symlink = %+v, %v", stat, err)
	}
}

func TestRenameCaseOnly(t *testing.T) {
	workspace, _ := newTestWorkspace(t, Options{})
	ctx := context.Background()
	if _, err := workspace.Write(ctx, "a.txt", []byte("x"), WriteOptions{}); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := workspace.Rename(ctx, "a.txt", "A.txt"); err != nil {
		t.Fatalf("case-only Rename: %v", err)
	}
	if _, err := workspace.Stat(ctx, "A.txt"); err != nil {
		t.Fatalf("Stat renamed: %v", err)
	}
}

func TestEngineCloseWithOpenHandle(t *testing.T) {
	root := t.TempDir()
	engine, err := New(Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	workspace, err := engine.Open(root)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := engine.Close(); err != nil {
		t.Fatalf("Engine.Close: %v", err)
	}
	if _, err := workspace.Read(context.Background(), "a.txt"); !errors.Is(err, ErrWorkspaceClosed) {
		t.Fatalf("Read after Engine.Close = %v", err)
	}
	if err := workspace.Close(); err != nil {
		t.Fatalf("Workspace.Close: %v", err)
	}
	if err := engine.Close(); err != nil {
		t.Fatalf("second Engine.Close: %v", err)
	}
}

func TestWriteConflictPreservesOriginal(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	if _, err := workspace.Write(ctx, "a.txt", []byte("one"), WriteOptions{}); err != nil {
		t.Fatalf("Write: %v", err)
	}
	content, err := workspace.Read(ctx, "a.txt")
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("two"), 0o644); err != nil {
		t.Fatalf("external write: %v", err)
	}
	if _, err := workspace.Write(ctx, "a.txt", []byte("three"), WriteOptions{
		Precondition: WriteMatch, ExpectedETag: content.ETag,
	}); !errors.Is(err, ErrChangedOnDisk) {
		t.Fatalf("stale write = %v", err)
	}
	onDisk, err := os.ReadFile(filepath.Join(root, "a.txt"))
	if err != nil || string(onDisk) != "two" {
		t.Fatalf("original was overwritten: %q, %v", onDisk, err)
	}
}

func mustWrite(t *testing.T, root, rel, data string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("MkdirAll(%s): %v", rel, err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatalf("WriteFile(%s): %v", rel, err)
	}
}

func containsName(names []string, want string) bool {
	for _, name := range names {
		if name == want {
			return true
		}
	}
	return false
}

func TestListPagePagination(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	for _, name := range []string{"a.txt", "b.txt", "c.txt", "d.txt", "e.txt"} {
		mustWrite(t, root, name, name)
	}
	first, err := workspace.ListPage(context.Background(), "", ListOptions{
		Limit: 2, IncludeIgnored: true, IncludeDotfiles: true,
	})
	if err != nil {
		t.Fatalf("ListPage first: %v", err)
	}
	if first.Total != 5 || len(first.Entries) != 2 || !first.Truncated ||
		first.Entries[0].Name != "a.txt" || first.Entries[1].Name != "b.txt" {
		t.Fatalf("first page = %+v", first)
	}
	second, err := workspace.ListPage(context.Background(), "", ListOptions{
		Offset: 2, Limit: 2, IncludeIgnored: true, IncludeDotfiles: true,
	})
	if err != nil {
		t.Fatalf("ListPage second: %v", err)
	}
	if second.Total != 5 || len(second.Entries) != 2 || !second.Truncated ||
		second.Entries[0].Name != "c.txt" || second.Entries[1].Name != "d.txt" {
		t.Fatalf("second page = %+v", second)
	}
	last, err := workspace.ListPage(context.Background(), "", ListOptions{
		Offset: 4, Limit: 2, IncludeIgnored: true, IncludeDotfiles: true,
	})
	if err != nil {
		t.Fatalf("ListPage last: %v", err)
	}
	if last.Total != 5 || len(last.Entries) != 1 || last.Truncated || last.Entries[0].Name != "e.txt" {
		t.Fatalf("last page = %+v", last)
	}
	empty, err := workspace.ListPage(context.Background(), "", ListOptions{
		Offset: 10, Limit: 2, IncludeIgnored: true, IncludeDotfiles: true,
	})
	if err != nil || empty.Total != 5 || len(empty.Entries) != 0 || empty.Truncated {
		t.Fatalf("empty page = %+v, %v", empty, err)
	}
	for _, opts := range []ListOptions{{Offset: -1}, {Limit: -1}} {
		if _, err := workspace.ListPage(context.Background(), "", opts); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("ListPage(%+v) error = %v, want ErrInvalidArgument", opts, err)
		}
	}
}

func TestListPageFiltersIgnoredAndDotfiles(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true},
	})
	mustWrite(t, root, ".gitignore", "*.log\nnode_modules/\n")
	mustWrite(t, root, ".env", "TOKEN=x")
	mustWrite(t, root, "visible.txt", "visible")
	mustWrite(t, root, "ignored.log", "ignored")
	mustWrite(t, root, "node_modules/pkg.js", "module")
	if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatalf("mkdir .git: %v", err)
	}

	names := func(listing Listing) string {
		out := make([]string, 0, len(listing.Entries))
		for _, entry := range listing.Entries {
			out = append(out, entry.Name)
		}
		return strings.Join(out, ",")
	}

	filtered, err := workspace.ListPage(context.Background(), "", ListOptions{
		IncludeIgnored: false, IncludeDotfiles: true,
	})
	if err != nil {
		t.Fatalf("ListPage filtered: %v", err)
	}
	if got := names(filtered); got != ".env,.gitignore,visible.txt" || filtered.Total != 3 || filtered.Truncated {
		t.Fatalf("filtered entries = %q total=%d truncated=%v", got, filtered.Total, filtered.Truncated)
	}
	noDots, err := workspace.ListPage(context.Background(), "", ListOptions{
		IncludeIgnored: false, IncludeDotfiles: false,
	})
	if err != nil || names(noDots) != "visible.txt" {
		t.Fatalf("no-dot entries = %q, %v", names(noDots), err)
	}
	all, err := workspace.ListPage(context.Background(), "", ListOptions{
		IncludeIgnored: true, IncludeDotfiles: true,
	})
	if err != nil {
		t.Fatalf("ListPage all: %v", err)
	}
	if got := names(all); got != "node_modules,.env,.gitignore,ignored.log,visible.txt" {
		t.Fatalf("all entries = %q", got)
	}
	for _, entry := range all.Entries {
		wantIgnored := entry.Name == "ignored.log" || entry.Name == "node_modules"
		if entry.Ignored != wantIgnored {
			t.Fatalf("entry %q ignored = %v, want %v", entry.Name, entry.Ignored, wantIgnored)
		}
	}
}

func TestListPageSorting(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	mustWrite(t, root, "b.go", "b")
	mustWrite(t, root, "a.ts", "a")
	mustWrite(t, root, "c.go", "c")
	if err := os.MkdirAll(filepath.Join(root, "zdir"), 0o755); err != nil {
		t.Fatal(err)
	}
	page, err := workspace.ListPage(context.Background(), "", ListOptions{
		IncludeIgnored: true, IncludeDotfiles: true, Sort: "type", Direction: "asc",
	})
	if err != nil {
		t.Fatalf("ListPage type sort: %v", err)
	}
	names := make([]string, 0, len(page.Entries))
	for _, entry := range page.Entries {
		names = append(names, entry.Name)
	}
	if got := strings.Join(names, ","); got != "zdir,b.go,c.go,a.ts" {
		t.Fatalf("type sort = %q", got)
	}
	page, err = workspace.ListPage(context.Background(), "", ListOptions{
		IncludeIgnored: true, IncludeDotfiles: true, Sort: "name", Direction: "desc",
	})
	if err != nil {
		t.Fatalf("ListPage name desc: %v", err)
	}
	names = names[:0]
	for _, entry := range page.Entries {
		names = append(names, entry.Name)
	}
	if got := strings.Join(names, ","); got != "zdir,c.go,b.go,a.ts" {
		t.Fatalf("name desc = %q", got)
	}
	if _, err := workspace.ListPage(context.Background(), "", ListOptions{Sort: "size"}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("invalid sort error = %v", err)
	}
}
