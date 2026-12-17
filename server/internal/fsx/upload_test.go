package fsx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUploadChunkedComplete(t *testing.T) {
	uploadDir := t.TempDir()
	workspace, root := newTestWorkspace(t, Options{UploadDir: uploadDir})
	ctx := context.Background()
	if err := os.MkdirAll(filepath.Join(root, "docs"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	begin, err := workspace.BeginUpload(ctx, "docs", "report.txt", 11)
	if err != nil {
		t.Fatalf("BeginUpload: %v", err)
	}
	if begin.UploadID == "" || begin.ChunkSize != UploadChunkBytes {
		t.Fatalf("begin = %+v", begin)
	}
	received, err := workspace.WriteUploadChunk(ctx, begin.UploadID, 0, []byte("hello "))
	if err != nil || received != 6 {
		t.Fatalf("chunk 1 = %d, %v", received, err)
	}
	// A repeated chunk is idempotent after a dropped response.
	received, err = workspace.WriteUploadChunk(ctx, begin.UploadID, 0, []byte("hello "))
	if err != nil || received != 6 {
		t.Fatalf("duplicate chunk = %d, %v", received, err)
	}
	if _, err := workspace.WriteUploadChunk(ctx, begin.UploadID, 4, []byte("lo w")); !errors.Is(err, ErrUploadOffset) {
		t.Fatalf("offset mismatch = %v, want ErrUploadOffset", err)
	}
	received, err = workspace.WriteUploadChunk(ctx, begin.UploadID, 6, []byte("world"))
	if err != nil || received != 11 {
		t.Fatalf("chunk 2 = %d, %v", received, err)
	}
	result, err := workspace.CompleteUpload(ctx, begin.UploadID)
	if err != nil {
		t.Fatalf("CompleteUpload: %v", err)
	}
	if result.Path != "docs/report.txt" || result.Renamed || result.Size != 11 {
		t.Fatalf("result = %+v", result)
	}
	data, err := os.ReadFile(filepath.Join(root, "docs", "report.txt"))
	if err != nil || string(data) != "hello world" {
		t.Fatalf("content = %q, %v", data, err)
	}
	// Complete is idempotent for the retained session.
	again, err := workspace.CompleteUpload(ctx, begin.UploadID)
	if err != nil || again != result {
		t.Fatalf("repeat complete = %+v, %v", again, err)
	}
	entries, err := os.ReadDir(uploadDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), uploadStagingPrefix) {
			t.Fatalf("staging leaked after complete: %s", entry.Name())
		}
	}
}

func TestUploadNeverOverwritesAndZeroByte(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "note.txt", "existing")
	begin, err := workspace.BeginUpload(ctx, "", "note.txt", 3)
	if err != nil {
		t.Fatalf("BeginUpload: %v", err)
	}
	if _, err := workspace.WriteUploadChunk(ctx, begin.UploadID, 0, []byte("new")); err != nil {
		t.Fatalf("chunk: %v", err)
	}
	result, err := workspace.CompleteUpload(ctx, begin.UploadID)
	if err != nil {
		t.Fatalf("CompleteUpload: %v", err)
	}
	if result.Path != "note 2.txt" || !result.Renamed {
		t.Fatalf("result = %+v", result)
	}
	old, _ := os.ReadFile(filepath.Join(root, "note.txt"))
	added, _ := os.ReadFile(filepath.Join(root, "note 2.txt"))
	if string(old) != "existing" || string(added) != "new" {
		t.Fatalf("old=%q added=%q", old, added)
	}
	empty, err := workspace.BeginUpload(ctx, "", "empty.bin", 0)
	if err != nil {
		t.Fatalf("zero-byte begin: %v", err)
	}
	if _, err := workspace.CompleteUpload(ctx, empty.UploadID); err != nil {
		t.Fatalf("zero-byte complete: %v", err)
	}
	if info, err := os.Stat(filepath.Join(root, "empty.bin")); err != nil || info.Size() != 0 {
		t.Fatalf("empty file = %+v, %v", info, err)
	}
}

func TestUploadIncompleteAndAbort(t *testing.T) {
	uploadDir := t.TempDir()
	workspace, _ := newTestWorkspace(t, Options{UploadDir: uploadDir})
	ctx := context.Background()
	begin, err := workspace.BeginUpload(ctx, "", "data.bin", 10)
	if err != nil {
		t.Fatalf("BeginUpload: %v", err)
	}
	if _, err := workspace.WriteUploadChunk(ctx, begin.UploadID, 0, []byte("abc")); err != nil {
		t.Fatalf("chunk: %v", err)
	}
	if _, err := workspace.CompleteUpload(ctx, begin.UploadID); !errors.Is(err, ErrUploadIncomplete) {
		t.Fatalf("early complete = %v, want ErrUploadIncomplete", err)
	}
	if err := workspace.AbortUpload(ctx, begin.UploadID); err != nil {
		t.Fatalf("AbortUpload: %v", err)
	}
	if _, err := workspace.CompleteUpload(ctx, begin.UploadID); !errors.Is(err, ErrUploadNotFound) {
		t.Fatalf("complete after abort = %v, want ErrUploadNotFound", err)
	}
	entries, _ := os.ReadDir(uploadDir)
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), uploadStagingPrefix) {
			t.Fatalf("staging leaked after abort: %s", entry.Name())
		}
	}
}

func TestUploadValidationAndExpiry(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		MaxUploadBytes:   4,
		UploadSessionTTL: 20 * time.Millisecond,
	})
	ctx := context.Background()
	if _, err := workspace.BeginUpload(ctx, "", "big.bin", 5); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("oversize begin = %v, want ErrTooLarge", err)
	}
	if _, err := workspace.BeginUpload(ctx, "missing", "a.txt", 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing directory = %v, want ErrNotFound", err)
	}
	if _, err := workspace.BeginUpload(ctx, "", "../a.txt", 1); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("traversal name = %v, want ErrInvalidArgument", err)
	}
	if _, err := workspace.BeginUpload(ctx, "", "a.icode-write-x", 1); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("reserved name = %v, want ErrInvalidArgument", err)
	}
	if _, err := workspace.BeginUpload(ctx, "", "a.txt", -1); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("negative size = %v, want ErrInvalidArgument", err)
	}
	mustWrite(t, root, "not-a-dir", "x")
	if _, err := workspace.BeginUpload(ctx, "not-a-dir", "a.txt", 1); !errors.Is(err, ErrNotDir) {
		t.Fatalf("file destination = %v, want ErrNotDir", err)
	}
	begin, err := workspace.BeginUpload(ctx, "", "later.txt", 1)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	time.Sleep(120 * time.Millisecond)
	if _, err := workspace.WriteUploadChunk(ctx, begin.UploadID, 0, []byte("x")); !errors.Is(err, ErrUploadNotFound) {
		t.Fatalf("expired chunk = %v, want ErrUploadNotFound", err)
	}
}

func TestUploadSweepsStaleStaging(t *testing.T) {
	uploadDir := t.TempDir()
	stale := filepath.Join(uploadDir, uploadStagingPrefix+"stale.part")
	if err := os.WriteFile(stale, []byte("partial"), 0o600); err != nil {
		t.Fatalf("write stale: %v", err)
	}
	workspace, _ := newTestWorkspace(t, Options{UploadDir: uploadDir})
	begin, err := workspace.BeginUpload(context.Background(), "", "a.txt", 1)
	if err != nil {
		t.Fatalf("BeginUpload: %v", err)
	}
	if _, err := os.Stat(stale); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale staging still exists: %v", err)
	}
	if err := workspace.AbortUpload(context.Background(), begin.UploadID); err != nil {
		t.Fatalf("AbortUpload: %v", err)
	}
}

func TestUploadListHidesWriterTemp(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	mustWrite(t, root, ".icode-write-upload-temp", "partial")
	mustWrite(t, root, "visible.txt", "ok")
	listing, err := workspace.List(context.Background(), "")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	for _, entry := range listing.Entries {
		if strings.Contains(entry.Name, ".icode-write-") {
			t.Fatalf("internal temp leaked into listing: %+v", entry)
		}
	}
}
