//go:build linux || darwin

package ptyx

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

func platformSpawn(resolved, _ string, _, _ []string) (spawnSpec, error) {
	return spawnSpec{Path: resolved}, nil
}

func waitStatus(state *os.ProcessState, waitErr error) (ExitStatus, error) {
	status := ExitStatus{Code: -1}
	if state != nil {
		status.Code = state.ExitCode()
		if ws, ok := state.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			status.Signal = ws.Signal()
		}
	}
	if waitErr != nil {
		var exitErr *exec.ExitError
		if !errors.As(waitErr, &exitErr) {
			return status, waitErr
		}
	}
	return status, nil
}

// closeConsole is a no-op on Unix: closing the parent slave after Start is what
// makes the master reach EIO when the child exits.
func closeConsole(uintptr) error { return nil }

// isClosedReadError reports the errors a Unix master returns once every slave
// descriptor is gone.
func isClosedReadError(err error) bool {
	return errors.Is(err, syscall.EIO) || errors.Is(err, os.ErrClosed)
}
