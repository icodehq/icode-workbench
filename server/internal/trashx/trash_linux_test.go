//go:build linux

package trashx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestTrashRestoreAndList(t *testing.T) {
	data := filepath.Join(t.TempDir(), "data")
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	store, err := New(data)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	worktree := t.TempDir()
	file := filepath.Join(worktree, "notes.txt")
	if err := os.WriteFile(file, []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	operation, results, err := store.Trash(context.Background(), "wt_1", []Item{
		{RelPath: "notes.txt", AbsPath: file, Kind: "file"},
	})
	if err != nil {
		t.Fatalf("Trash: %v", err)
	}
	if len(results) != 1 || !results[0].OK {
		t.Fatalf("results = %+v", results)
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("source still exists: %v", err)
	}
	if operation.ID == "" || len(operation.Entries) != 1 || !operation.Entries[0].Restorable {
		t.Fatalf("operation = %+v", operation)
	}
	info, err := os.ReadFile(operation.Entries[0].InfoPath)
	if err != nil {
		t.Fatalf("trashinfo: %v", err)
	}
	if string(info) == "" || operation.Entries[0].TrashRoot == "" {
		t.Fatalf("trashinfo empty: %q", info)
	}

	operations, err := store.List("wt_1")
	if err != nil || len(operations) != 1 || operations[0].ID != operation.ID {
		t.Fatalf("List = %+v, err = %v", operations, err)
	}

	restored, err := store.Restore(context.Background(), "wt_1", operation.ID, func(abs string) error {
		if filepath.Dir(abs) != worktree {
			return errors.New("outside")
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if len(restored) != 1 || !restored[0].OK {
		t.Fatalf("restore results = %+v", restored)
	}
	content, err := os.ReadFile(file)
	if err != nil || string(content) != "hello\n" {
		t.Fatalf("restored = %q, err = %v", content, err)
	}
	operations, err = store.List("wt_1")
	if err != nil || len(operations) != 0 {
		t.Fatalf("List after restore = %+v, err = %v", operations, err)
	}
}

func TestRestoreRefusesCollision(t *testing.T) {
	data := filepath.Join(t.TempDir(), "data")
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	store, err := New(data)
	if err != nil {
		t.Fatal(err)
	}
	worktree := t.TempDir()
	file := filepath.Join(worktree, "a.txt")
	if err := os.WriteFile(file, []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	operation, _, err := store.Trash(context.Background(), "wt_1", []Item{
		{RelPath: "a.txt", AbsPath: file, Kind: "file"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("two"), 0o644); err != nil {
		t.Fatal(err)
	}
	results, err := store.Restore(context.Background(), "wt_1", operation.ID, nil)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if len(results) != 1 || !errors.Is(results[0].Err, ErrDestinationExists) {
		t.Fatalf("results = %+v", results)
	}
	content, _ := os.ReadFile(file)
	if string(content) != "two" {
		t.Fatalf("collision overwritten: %q", content)
	}
}
