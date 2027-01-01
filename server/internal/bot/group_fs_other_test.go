//go:build !windows

package bot

import (
	"io/fs"
	"syscall"
)

// testTransientRemoveError simulates a sharing/lock failure that clears on a
// later retry (EBUSY / ENOTEMPTY on Unix).
func testTransientRemoveError(path string) error {
	return &fs.PathError{Op: "remove", Path: path, Err: syscall.EBUSY}
}
