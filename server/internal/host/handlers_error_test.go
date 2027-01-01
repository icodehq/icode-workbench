package host

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func rpcDetails(t *testing.T, rpc *protocol.RPCError) map[string]any {
	t.Helper()
	if rpc == nil || rpc.Data == nil || len(rpc.Data.Details) == 0 {
		t.Fatalf("rpc details missing: %+v", rpc)
	}
	var details map[string]any
	if err := json.Unmarshal(rpc.Data.Details, &details); err != nil {
		t.Fatalf("decode details %s: %v", rpc.Data.Details, err)
	}
	return details
}

// filesystemTestErrno returns the errno value the product's per-platform
// filesystem classification table expects: Win32 error numbers on Windows
// (see oserr_windows.go) and POSIX errnos elsewhere (see oserr_other.go), so
// the same category is exercised through the real platform table on every OS.
func filesystemTestErrno(windowsCode uint32, unixErrno syscall.Errno) error {
	if runtime.GOOS == "windows" {
		return syscall.Errno(windowsCode)
	}
	return unixErrno
}

func TestHostRPCErrorClassifiesFilesystemErrors(t *testing.T) {
	// Build fixture paths from a real absolute temp directory so the
	// below-"/bots/" re-relativization in displaySafePath works identically on
	// Windows and POSIX; the leak checks use this fixture's own absolute prefix.
	secretRoot := filepath.Join(t.TempDir(), "secret")
	botPath := func(elem ...string) string {
		return filepath.Join(append([]string{secretRoot, ".icode", "bots"}, elem...)...)
	}
	leakMarkers := []string{secretRoot, filepath.ToSlash(secretRoot)}

	for _, tc := range []struct {
		name    string
		err     error
		code    string
		message []string
		details map[string]string
		absent  []string
	}{
		{
			name: "wrapped_path_error_busy",
			err: fmt.Errorf("group workspace folder could not be removed: %w", &os.PathError{
				Op:   "remove",
				Path: botPath("group-room", "sub", "file.txt"),
				Err:  filesystemTestErrno(32, syscall.EBUSY), // ERROR_SHARING_VIOLATION
			}),
			code:    fsCategoryPathBusy,
			message: []string{"remove failed: the folder or a file in it is in use", "(group-room/sub/file.txt)"},
			details: map[string]string{"operation": "remove", "path": "group-room/sub/file.txt", "cause": "path_busy"},
			absent:  leakMarkers,
		},
		{
			name: "group_workspace_forbidden",
			err: &bot.GroupWorkspaceError{
				Operation: "group workspace folder could not be removed",
				Path:      "group-room/locked/file.txt",
				Err: &os.PathError{
					Op:   "remove",
					Path: botPath("group-room", "locked", "file.txt"),
					Err:  filesystemTestErrno(5, syscall.EACCES), // ERROR_ACCESS_DENIED
				},
			},
			code:    protocol.ErrForbidden,
			message: []string{"group workspace folder could not be removed: permission denied", "(group-room/locked/file.txt)"},
			details: map[string]string{"operation": "group workspace folder could not be removed", "path": "group-room/locked/file.txt", "cause": "forbidden"},
			absent:  leakMarkers,
		},
		{
			name: "group_workspace_no_space",
			err: &bot.GroupWorkspaceError{
				Operation: "group workspace folder could not be removed",
				Path:      "group-room",
				Err: &os.PathError{
					Op:   "remove",
					Path: botPath("group-room"),
					Err:  filesystemTestErrno(112, syscall.ENOSPC), // ERROR_DISK_FULL
				},
			},
			code:    protocol.ErrStorageNoSpace,
			message: []string{"group workspace folder could not be removed: not enough disk space", "(group-room)"},
			details: map[string]string{"operation": "group workspace folder could not be removed", "path": "group-room", "cause": "storage_no_space"},
			absent:  leakMarkers,
		},
		{
			name: "path_error_not_found",
			err: &os.PathError{
				Op:   "open",
				Path: botPath("group-room", "notes.md"),
				Err:  filesystemTestErrno(2, syscall.ENOENT), // ERROR_FILE_NOT_FOUND
			},
			code:    protocol.ErrNotFound,
			message: []string{"open failed: the path was not found", "(group-room/notes.md)"},
			details: map[string]string{"operation": "open", "path": "group-room/notes.md", "cause": "not_found"},
			absent:  leakMarkers,
		},
		{
			name: "group_workspace_unknown_cause",
			err: &bot.GroupWorkspaceError{
				Operation: "group workspace folder could not be removed",
				Path:      "group-room",
				Err:       errors.New("weird I/O failure"),
			},
			code:    protocol.ErrInternal,
			message: []string{"group workspace folder could not be removed: weird I/O failure", "(group-room)"},
			details: map[string]string{"operation": "group workspace folder could not be removed", "path": "group-room", "cause": "unknown"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rpc := rpcErrorOf(t, hostRPCError(tc.err))
			if rpc.Data.Code != tc.code {
				t.Fatalf("code = %q, want %q (%+v)", rpc.Data.Code, tc.code, rpc)
			}
			for _, part := range tc.message {
				if !strings.Contains(rpc.Message, part) {
					t.Fatalf("message %q missing %q", rpc.Message, part)
				}
			}
			for _, part := range tc.absent {
				if strings.Contains(rpc.Message, part) {
					t.Fatalf("message leaked %q: %q", part, rpc.Message)
				}
			}
			details := rpcDetails(t, rpc)
			for key, want := range tc.details {
				if got, _ := details[key].(string); got != want {
					t.Fatalf("details[%s] = %v, want %q", key, details[key], want)
				}
			}
		})
	}
}

func TestHostRPCErrorUnknownIncludesSanitizedCause(t *testing.T) {
	long := strings.Repeat("x", maxHostErrorCauseRunes+120) + "-TAIL\nsecond line"
	rpc := rpcErrorOf(t, hostRPCError(errors.New(long)))
	if rpc.Data.Code != protocol.ErrInternal {
		t.Fatalf("code = %q", rpc.Data.Code)
	}
	if rpc.Message == "host operation failed" {
		t.Fatal("bare generic fallback returned")
	}
	if !strings.HasPrefix(rpc.Message, "unexpected host error: ") {
		t.Fatalf("message = %q", rpc.Message)
	}
	if strings.Contains(rpc.Message, "second line") || strings.Contains(rpc.Message, "-TAIL") {
		t.Fatalf("message was not sanitized/truncated: %q", rpc.Message)
	}
	cause := strings.TrimPrefix(rpc.Message, "unexpected host error: ")
	if !strings.HasSuffix(cause, "…") || len([]rune(strings.TrimSuffix(cause, "…"))) > maxHostErrorCauseRunes {
		t.Fatalf("cause = %q (runes=%d)", cause, len([]rune(cause)))
	}
	if details := rpcDetails(t, rpc); details["cause"] != "unknown" {
		t.Fatalf("details = %+v", details)
	}
}

func TestHostRPCErrorLaunchErrorPrecedence(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
	}{
		{name: "chat_unavailable", err: fmt.Errorf("%w: open failed", session.ErrChatUnavailable)},
		{name: "invalid_request", err: fmt.Errorf("%w: bad args", session.ErrInvalidRequest)},
		{name: "forbidden", err: fmt.Errorf("%w: denied", session.ErrUnsupportedPermissionMode)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rpc := rpcErrorOf(t, hostRPCError(&session.LaunchError{
				SessionID: "ses_launch",
				Stage:     "open",
				Err:       tc.err,
			}))
			if rpc.Data.Code != protocol.ErrLaunchFailed {
				t.Fatalf("code = %q, want %q (%+v)", rpc.Data.Code, protocol.ErrLaunchFailed, rpc)
			}
			if !strings.Contains(rpc.Message, "session launch failed at open: ") {
				t.Fatalf("message = %q", rpc.Message)
			}
			if !strings.Contains(rpc.Message, tc.err.Error()) {
				t.Fatalf("message %q lost cause %q", rpc.Message, tc.err.Error())
			}
			if details := rpcDetails(t, rpc); details["stage"] != "open" {
				t.Fatalf("details = %+v", details)
			}
		})
	}
}

func TestHostRPCErrorGroupConflictUnchanged(t *testing.T) {
	rpc := rpcErrorOf(t, hostRPCError(bot.ErrGroupActiveSessions))
	if rpc.Data.Code != protocol.ErrGroupConflict {
		t.Fatalf("code = %q", rpc.Data.Code)
	}
	if !strings.Contains(rpc.Message, "active member sessions") {
		t.Fatalf("message = %q", rpc.Message)
	}
}

func TestWindowsFilesystemCategory(t *testing.T) {
	for _, tc := range []struct {
		code     uint32
		category string
		ok       bool
	}{
		{32, "path_busy", true},
		{33, "path_busy", true},
		{145, "path_busy", true},
		{5, "forbidden", true},
		{112, "storage_no_space", true},
		{2, "not_found", true},
		{3, "not_found", true},
		{1, "", false},
	} {
		category, ok := windowsFilesystemCategory(tc.code)
		if category != tc.category || ok != tc.ok {
			t.Fatalf("windowsFilesystemCategory(%d) = %q,%v want %q,%v", tc.code, category, ok, tc.category, tc.ok)
		}
	}
}

type failingRepoBackend struct {
	*fakeBackend
	err error
}

func (b *failingRepoBackend) Repositories(context.Context) ([]workspace.Repository, error) {
	return nil, b.err
}

func TestHostRPCDispatcherLogsFullError(t *testing.T) {
	longCause := "ambiguous custom failure: " + strings.Repeat("Z", 420) + " FULL-TAIL"
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	agent := &Agent{
		backend:  &failingRepoBackend{fakeBackend: &fakeBackend{}, err: errors.New(longCause)},
		logger:   logger,
		identity: Identity{HostID: "hst_log_test"},
	}
	_, err := agent.handleRequest(context.Background(), protocol.MethodRepoList, nil)
	if err == nil {
		t.Fatal("expected repo.list error")
	}
	rpc := rpcErrorOf(t, err)
	if rpc.Data.Code != protocol.ErrInternal {
		t.Fatalf("code = %q", rpc.Data.Code)
	}
	if strings.Contains(rpc.Message, "FULL-TAIL") {
		t.Fatalf("rpc message was not truncated: %q", rpc.Message)
	}
	if rpc.Message == "host operation failed" {
		t.Fatalf("bare fallback returned: %q", rpc.Message)
	}
	logged := logBuf.String()
	if !strings.Contains(logged, "level=ERROR") {
		t.Fatalf("expected error level log, got %q", logged)
	}
	for _, want := range []string{
		"msg=\"host rpc error\"",
		"method=repo.list",
		"code=internal",
		"hostId=hst_log_test",
		"FULL-TAIL",
	} {
		if !strings.Contains(logged, want) {
			t.Fatalf("log %q missing %q", logged, want)
		}
	}
	if !strings.Contains(logged, longCause) {
		t.Fatalf("log did not include the full cause: %q", logged)
	}
}

func TestGroupWorkspaceDeleteClassifiedErrorEndToEnd(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX directory permissions are required to lock a folder")
	}
	var logBuf bytes.Buffer
	agent, _ := groupTestAgent(t)
	agent.logger = slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	agent.identity = Identity{HostID: "hst_group_test"}
	ctx := context.Background()
	ws := groupTestWorkspace(t, agent, "grp_locked", "Locked room", "group-locked-room")
	lockedDir := filepath.Join(ws.WorkspacePath, "locked")
	if err := os.MkdirAll(lockedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	lockedFile := filepath.Join(lockedDir, "note.txt")
	if err := os.WriteFile(lockedFile, []byte("hold"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(lockedDir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(lockedDir, 0o755) })

	_, err := agent.handleRequest(ctx, protocol.MethodGroupWorkspaceDelete,
		mustJSON(t, protocol.GroupWorkspaceDeleteParams{GroupID: "grp_locked"}))
	if err == nil {
		t.Fatal("expected workspace delete failure")
	}
	rpc := rpcErrorOf(t, err)
	if rpc.Data.Code != protocol.ErrForbidden {
		t.Fatalf("code = %q, message = %q", rpc.Data.Code, rpc.Message)
	}
	if !strings.Contains(rpc.Message, "group workspace folder could not be removed: permission denied") ||
		!strings.Contains(rpc.Message, "group-locked-room/locked/note.txt") {
		t.Fatalf("message = %q", rpc.Message)
	}
	if strings.Contains(rpc.Message, filepath.Dir(ws.WorkspacePath)) {
		t.Fatalf("message leaked absolute path: %q", rpc.Message)
	}
	details := rpcDetails(t, rpc)
	if details["cause"] != "forbidden" || details["path"] != "group-locked-room/locked/note.txt" ||
		details["operation"] != "group workspace folder could not be removed" {
		t.Fatalf("details = %+v", details)
	}
	logged := logBuf.String()
	for _, want := range []string{
		"msg=\"host rpc error\"",
		"level=WARN",
		"method=group.workspace.delete",
		"code=forbidden",
		"hostId=hst_group_test",
		"permission denied",
	} {
		if !strings.Contains(logged, want) {
			t.Fatalf("log %q missing %q", logged, want)
		}
	}

	if err := os.Chmod(lockedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupWorkspaceDelete,
		mustJSON(t, protocol.GroupWorkspaceDeleteParams{GroupID: "grp_locked"})); err != nil {
		t.Fatalf("retry delete: %v", err)
	}
	if _, err := os.Stat(ws.WorkspacePath); !os.IsNotExist(err) {
		t.Fatalf("workspace still exists: %v", err)
	}
}
