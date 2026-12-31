//go:build !windows

package host

import (
	"errors"
	"syscall"
)

func platformFilesystemCategory(err error) (string, bool) {
	switch {
	case errors.Is(err, syscall.EBUSY), errors.Is(err, syscall.ENOTEMPTY):
		return fsCategoryPathBusy, true
	case errors.Is(err, syscall.EPERM), errors.Is(err, syscall.EACCES), errors.Is(err, syscall.EROFS):
		return fsCategoryForbidden, true
	case errors.Is(err, syscall.ENOSPC):
		return fsCategoryStorageNoSpace, true
	case errors.Is(err, syscall.ENOENT):
		return fsCategoryNotFound, true
	}
	return "", false
}
