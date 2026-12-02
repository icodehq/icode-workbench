//go:build !linux && !darwin && !windows

package ptyx

import (
	"errors"
	"os"
)

func platformSpawn(string, string, []string, []string) (spawnSpec, error) {
	return spawnSpec{}, ErrUnsupported
}

func waitStatus(*os.ProcessState, error) (ExitStatus, error) {
	return ExitStatus{Code: -1}, ErrUnsupported
}

func closeConsole(uintptr) error { return nil }

func isClosedReadError(err error) bool { return errors.Is(err, os.ErrClosed) }
