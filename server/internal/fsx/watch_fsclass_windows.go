//go:build windows

package fsx

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// autoNativeOK rejects UNC and remote drives, where ReadDirectoryChangesW is
// unreliable or unsupported.
func autoNativeOK(abs, _ string) bool {
	if strings.HasPrefix(abs, `\\`) {
		return false
	}
	volume := filepath.VolumeName(abs)
	if volume == "" {
		return false
	}
	pointer, err := windows.UTF16PtrFromString(volume + `\`)
	if err != nil {
		return false
	}
	return windows.GetDriveType(pointer) != windows.DRIVE_REMOTE
}
