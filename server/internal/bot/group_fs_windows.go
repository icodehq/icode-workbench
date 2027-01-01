//go:build windows

package bot

import (
	"errors"
	"syscall"
)

// groupWorkspaceTransientRemoveError matches sharing/lock failures that can
// clear once another process releases the folder: ERROR_SHARING_VIOLATION,
// ERROR_LOCK_VIOLATION and ERROR_DIR_NOT_EMPTY.
func groupWorkspaceTransientRemoveError(err error) bool {
	for _, code := range []uint32{32, 33, 145} {
		if errors.Is(err, syscall.Errno(code)) {
			return true
		}
	}
	return false
}
