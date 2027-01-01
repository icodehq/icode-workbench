//go:build windows

package bot

import (
	"io/fs"
	"syscall"
)

// testTransientRemoveError simulates a Windows sharing violation that clears
// on a later retry (ERROR_SHARING_VIOLATION = 32).
func testTransientRemoveError(path string) error {
	return &fs.PathError{Op: "remove", Path: path, Err: syscall.Errno(32)}
}
