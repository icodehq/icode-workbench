package bot

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func TestDeleteGroupWorkspaceWrapsRelativePathAndCause(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX directory permissions are required to lock a folder")
	}
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()
	workspace, err := service.CreateGroupWorkspace(ctx, "grp_lock", "Locked room", "group-locked")
	if err != nil {
		t.Fatal(err)
	}
	lockedDir := filepath.Join(workspace.WorkspacePath, "locked")
	if err := os.MkdirAll(lockedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(lockedDir, "note.txt"), []byte("hold"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(lockedDir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(lockedDir, 0o755) })

	err = service.DeleteGroupWorkspace(ctx, "grp_lock")
	if err == nil {
		t.Fatal("expected locked folder delete to fail")
	}
	var workspaceErr *GroupWorkspaceError
	if !errors.As(err, &workspaceErr) {
		t.Fatalf("error = %T %v, want *GroupWorkspaceError", err, err)
	}
	if workspaceErr.Operation != "group workspace folder could not be removed" {
		t.Fatalf("operation = %q", workspaceErr.Operation)
	}
	if workspaceErr.Path != "group-locked/locked/note.txt" {
		t.Fatalf("path = %q", workspaceErr.Path)
	}
	if !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("cause = %v, want permission error", errors.Unwrap(workspaceErr))
	}
	if _, err := store.Groups().Get(ctx, "grp_lock"); err != nil {
		t.Fatalf("group row was removed after failure: %v", err)
	}
	if _, err := os.Stat(workspace.WorkspacePath); err != nil {
		t.Fatalf("workspace folder was removed after failure: %v", err)
	}

	if err := os.Chmod(lockedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := service.DeleteGroupWorkspace(ctx, "grp_lock"); err != nil {
		t.Fatalf("retry delete: %v", err)
	}
	if _, err := os.Stat(workspace.WorkspacePath); !os.IsNotExist(err) {
		t.Fatalf("workspace still exists after retry: %v", err)
	}
}

func TestDeleteGroupWorkspaceRefusesActiveSeat(t *testing.T) {
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()
	if _, err := service.CreateGroupWorkspace(ctx, "grp_active", "Active room", "group-active"); err != nil {
		t.Fatal(err)
	}
	member, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	if err := store.Sessions().Insert(ctx, hostdata.Session{
		ID: "ses_seat_active", BotID: member.ID, GroupID: "grp_active", Title: "Active room — Nova",
		Kind: hostdata.SessionKindChat, Harness: "claude", State: hostdata.SessionStateLive,
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	err = service.DeleteGroupWorkspace(ctx, "grp_active")
	if !errors.Is(err, ErrGroupActiveSessions) {
		t.Fatalf("error = %v, want ErrGroupActiveSessions", err)
	}
	if _, err := store.Groups().Get(ctx, "grp_active"); err != nil {
		t.Fatalf("group row was removed: %v", err)
	}
}
