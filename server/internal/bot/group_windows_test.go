//go:build windows

package bot

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// holdWindowsFileNoShare opens path with a zero share mode so Windows refuses
// to delete or rename it (ERROR_SHARING_VIOLATION) until the handle closes.
func holdWindowsFileNoShare(t *testing.T, path string) syscall.Handle {
	t.Helper()
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatalf("CreateFile(%s): %v", path, err)
	}
	return handle
}

func TestDeleteGroupWorkspaceRetriesWindowsSharingViolation(t *testing.T) {
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()
	workspace, err := service.CreateGroupWorkspace(ctx, "grp_winretry", "Shared room", "group-winretry")
	if err != nil {
		t.Fatal(err)
	}
	heldPath := filepath.Join(workspace.WorkspacePath, "held.txt")
	handle := holdWindowsFileNoShare(t, heldPath)
	closed := false
	closeHandle := func() {
		if !closed {
			closed = true
			_ = syscall.CloseHandle(handle)
		}
	}
	defer closeHandle()

	removeAll := service.removeAll
	calls := 0
	service.removeAll = func(path string) error {
		calls++
		return removeAll(path)
	}
	// The first RemoveAll hits the real sharing violation; the retry delay
	// releases the handle so the second attempt succeeds.
	service.retrySleep = func(time.Duration) { closeHandle() }

	if err := service.DeleteGroupWorkspace(ctx, "grp_winretry"); err != nil {
		t.Fatalf("delete after releasing the sharing handle: %v", err)
	}
	if calls != 2 {
		t.Fatalf("removeAll calls = %d, want 2 (violation + retry)", calls)
	}
	if _, err := os.Stat(workspace.WorkspacePath); !os.IsNotExist(err) {
		t.Fatalf("workspace folder still exists after retry: %v", err)
	}
	if _, err := store.Groups().Get(ctx, "grp_winretry"); !errors.Is(err, hostdata.ErrNotFound) {
		t.Fatalf("group row after retry = %v, want not found", err)
	}
}

func TestDeleteGroupWorkspaceReportsSharingViolationAndKeepsRow(t *testing.T) {
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()
	workspace, err := service.CreateGroupWorkspace(ctx, "grp_winheld", "Held room", "group-winheld")
	if err != nil {
		t.Fatal(err)
	}
	heldPath := filepath.Join(workspace.WorkspacePath, "held.txt")
	handle := holdWindowsFileNoShare(t, heldPath)
	closed := false
	closeHandle := func() {
		if !closed {
			closed = true
			_ = syscall.CloseHandle(handle)
		}
	}
	defer closeHandle()

	removeAll := service.removeAll
	calls := 0
	service.removeAll = func(path string) error {
		calls++
		return removeAll(path)
	}
	sleeps := 0
	service.retrySleep = func(time.Duration) { sleeps++ }

	err = service.DeleteGroupWorkspace(ctx, "grp_winheld")
	var workspaceErr *GroupWorkspaceError
	if !errors.As(err, &workspaceErr) {
		t.Fatalf("error = %T %v, want *GroupWorkspaceError", err, err)
	}
	if !groupWorkspaceTransientRemoveError(errors.Unwrap(workspaceErr)) {
		t.Fatalf("cause = %v, want a transient sharing violation", errors.Unwrap(workspaceErr))
	}
	if calls != 3 || sleeps != 2 {
		t.Fatalf("calls=%d sleeps=%d, want 3 attempts with 2 delays", calls, sleeps)
	}
	if !strings.HasPrefix(workspaceErr.Path, "group-winheld") ||
		strings.ContainsAny(workspaceErr.Path, `:\`) {
		t.Fatalf("path = %q, want a bots-relative path under group-winheld", workspaceErr.Path)
	}
	if _, err := store.Groups().Get(ctx, "grp_winheld"); err != nil {
		t.Fatalf("group row was removed while the folder is locked: %v", err)
	}
	if _, err := os.Stat(heldPath); err != nil {
		t.Fatalf("locked file was removed while held: %v", err)
	}

	closeHandle()
	if err := service.DeleteGroupWorkspace(ctx, "grp_winheld"); err != nil {
		t.Fatalf("delete after closing the handle: %v", err)
	}
}
