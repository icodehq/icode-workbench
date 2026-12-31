//go:build windows

package host

import (
	"errors"
	"syscall"
)

func platformFilesystemCategory(err error) (string, bool) {
	for _, code := range []uint32{2, 3, 5, 32, 33, 112, 145} {
		if errors.Is(err, syscall.Errno(code)) {
			return windowsFilesystemCategory(code)
		}
	}
	return "", false
}
