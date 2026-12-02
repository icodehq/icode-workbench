//go:build windows

package ptyx

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"golang.org/x/sys/windows"
)

// platformSpawn routes .cmd/.bat shims through an absolute ComSpec. go-pty
// honors SysProcAttr.CmdLine verbatim and uses Path as lpApplicationName, so
// both must already be resolved; its Windows LookPath consults the host
// environment rather than the caller's Env.
func platformSpawn(resolved, dir string, argv, env []string) (spawnSpec, error) {
	if !execx.IsCmdShim(resolved) {
		return spawnSpec{Path: resolved}, nil
	}
	comspec := execx.ComSpecFromEnv(env)
	if !filepath.IsAbs(comspec) {
		absolute, err := execx.ResolveExecutable(comspec, dir, env)
		if err != nil {
			return spawnSpec{}, err
		}
		comspec = absolute
	}
	return spawnSpec{
		Path: comspec,
		SysProcAttr: &syscall.SysProcAttr{
			CmdLine: execx.WindowsCommandLine(comspec, resolved, argv[1:]),
		},
	}, nil
}

func waitStatus(state *os.ProcessState, waitErr error) (ExitStatus, error) {
	status := ExitStatus{Code: -1}
	if state != nil {
		status.Code = state.ExitCode()
	}
	if waitErr != nil {
		var exitErr *exec.ExitError
		if !errors.As(waitErr, &exitErr) {
			return status, waitErr
		}
	}
	return status, nil
}

func closeConsole(handle uintptr) error {
	if handle == 0 {
		return nil
	}
	windows.ClosePseudoConsole(windows.Handle(handle))
	return nil
}

func isClosedReadError(err error) bool {
	return errors.Is(err, os.ErrClosed) ||
		errors.Is(err, windows.ERROR_BROKEN_PIPE) ||
		errors.Is(err, windows.ERROR_INVALID_HANDLE)
}
