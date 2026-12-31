package host

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/storage"
)

func newStorageTestAgent(t *testing.T) (*Agent, string, string) {
	t.Helper()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "host.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	locationFile := filepath.Join(t.TempDir(), storage.LocationFileName)
	agent := &Agent{
		opts: Options{
			DataDir: dataDir, WorktreeRoot: storage.DefaultWorktreeRoot(dataDir),
			LocationFile: locationFile,
		},
		logger: slog.New(slog.DiscardHandler),
	}
	agent.moveExit = func() {}
	return agent, dataDir, locationFile
}

func TestStorageInfoReportsLocationAndUsage(t *testing.T) {
	agent, dataDir, _ := newStorageTestAgent(t)
	value, err := agent.handleStorageInfo(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	info, ok := value.(protocol.StorageInfoResult)
	if !ok {
		t.Fatalf("result = %T", value)
	}
	if info.DataDir != dataDir || info.WorktreeRoot != storage.DefaultWorktreeRoot(dataDir) {
		t.Fatalf("info = %+v", info)
	}
	if !info.CanMove {
		t.Fatal("expected canMove")
	}
	if info.Usage.HostBytes <= 0 {
		t.Fatalf("host usage = %d", info.Usage.HostBytes)
	}
}

func TestStorageMoveWritesPendingRequest(t *testing.T) {
	agent, _, locationFile := newStorageTestAgent(t)
	target := filepath.Join(t.TempDir(), "newdata")
	value, err := agent.handleStorageMove(context.Background(), protocol.StorageMoveParams{DataDir: target})
	if err != nil {
		t.Fatal(err)
	}
	result, ok := value.(protocol.StorageMoveResult)
	if !ok || !result.Restarting || result.DataDir != target {
		t.Fatalf("result = %+v", value)
	}
	pending, err := storage.LoadPending(storage.PendingPath(locationFile))
	if err != nil {
		t.Fatal(err)
	}
	if pending.To.DataDir != target || pending.From.DataDir != agent.opts.DataDir {
		t.Fatalf("pending = %+v", pending)
	}
	if pending.To.WorktreeRoot != storage.DefaultWorktreeRoot(target) {
		t.Fatalf("pending worktree root = %q", pending.To.WorktreeRoot)
	}
}

func TestStorageMoveRejectsNonEmptyTarget(t *testing.T) {
	agent, _, _ := newStorageTestAgent(t)
	target := t.TempDir()
	if err := os.WriteFile(filepath.Join(target, "stray"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := agent.handleStorageMove(context.Background(), protocol.StorageMoveParams{DataDir: target})
	if err == nil {
		t.Fatal("expected an error")
	}
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) || rpc.Data == nil || rpc.Data.Code != protocol.ErrStorageNotEmpty {
		t.Fatalf("error = %+v", err)
	}
}

func TestStorageCleanupRemovesOnlyPreviousHostData(t *testing.T) {
	agent, currentData, locationFile := newStorageTestAgent(t)
	oldData := t.TempDir()
	for _, path := range []string{
		filepath.Join(oldData, "host.db"),
		filepath.Join(oldData, "host.json"),
		filepath.Join(oldData, "providers", "p.json"),
		filepath.Join(oldData, "api.db"),
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	oldRoot := filepath.Join(t.TempDir(), "old-worktrees")
	if err := os.MkdirAll(oldRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldRoot, "marker"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := storage.SaveLocation(locationFile, storage.Location{
		Version: 1, DataDir: currentData, WorktreeRoot: storage.DefaultWorktreeRoot(currentData),
		Previous: &storage.Previous{DataDir: oldData, WorktreeRoot: oldRoot},
	}); err != nil {
		t.Fatal(err)
	}
	value, err := agent.handleStorageCleanup()
	if err != nil {
		t.Fatal(err)
	}
	result := value.(protocol.StorageCleanupResult)
	if result.FreedBytes <= 0 {
		t.Fatalf("freed = %d", result.FreedBytes)
	}
	if _, err := os.Stat(filepath.Join(oldData, "host.db")); !os.IsNotExist(err) {
		t.Fatalf("old host.db remains: %v", err)
	}
	if _, err := os.Stat(filepath.Join(oldData, "api.db")); err != nil {
		t.Fatalf("api.db must survive: %v", err)
	}
	if _, err := os.Stat(oldRoot); !os.IsNotExist(err) {
		t.Fatalf("old worktree root remains: %v", err)
	}
	updated, err := storage.LoadLocation(locationFile)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Previous != nil {
		t.Fatalf("previous still set: %+v", updated.Previous)
	}
}
