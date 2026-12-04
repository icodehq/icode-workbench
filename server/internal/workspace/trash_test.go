package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestTrashAndRestoreFiles(t *testing.T) {
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	service, worktreeID := fileTestWorktree(t)
	ctx := context.Background()
	worktree, err := service.GetWorktree(ctx, worktreeID)
	if err != nil {
		t.Fatalf("GetWorktree: %v", err)
	}
	file := filepath.Join(worktree.Path, "trash-me.txt")
	if err := os.WriteFile(file, []byte("trash me\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	result, err := service.TrashFiles(ctx, worktreeID, []string{"trash-me.txt"}, false)
	if err != nil {
		t.Fatalf("TrashFiles: %v", err)
	}
	if result.OperationID == "" || len(result.Entries) != 1 || !result.Entries[0].Restorable {
		t.Fatalf("result = %+v", result)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("file still exists: %v", err)
	}

	operations, err := service.ListTrash(ctx, worktreeID)
	if err != nil || len(operations) != 1 || operations[0].OperationID != result.OperationID {
		t.Fatalf("ListTrash = %+v, err = %v", operations, err)
	}

	restored, err := service.RestoreTrash(ctx, worktreeID, result.OperationID)
	if err != nil {
		t.Fatalf("RestoreTrash: %v", err)
	}
	if len(restored) != 1 || !restored[0].OK {
		t.Fatalf("restored = %+v", restored)
	}
	data, err := os.ReadFile(file)
	if err != nil || string(data) != "trash me\n" {
		t.Fatalf("restored content = %q, err = %v", data, err)
	}
	operations, err = service.ListTrash(ctx, worktreeID)
	if err != nil || len(operations) != 0 {
		t.Fatalf("ListTrash after restore = %+v, err = %v", operations, err)
	}

	invalid, err := service.TrashFiles(ctx, worktreeID, []string{""}, false)
	if err != nil {
		t.Fatalf("root trash: %v", err)
	}
	if len(invalid.Results) != 1 || invalid.Results[0].Err == nil {
		t.Fatalf("root result = %+v", invalid.Results)
	}
}
