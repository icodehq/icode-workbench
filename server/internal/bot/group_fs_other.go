//go:build !windows

package bot

import (
	"errors"
	"syscall"
)

// groupWorkspaceTransientRemoveError matches sharing/lock failures that can
// clear once another process releases the folder.
func groupWorkspaceTransientRemoveError(err error) bool {
	return errors.Is(err, syscall.EBUSY) || errors.Is(err, syscall.ENOTEMPTY)
}
