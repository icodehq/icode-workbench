//go:build windows

package lockfile

import (
	"errors"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/sys/windows"
)

// Lock is one held advisory lock.
type Lock struct {
	file       *os.File
	overlapped windows.Overlapped
	once       sync.Once
}

// Acquire opens or creates path and takes an exclusive non-blocking lock.
func Acquire(path string) (*Lock, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	lock := &Lock{file: file}
	handle := windows.Handle(file.Fd())
	if err := windows.LockFileEx(handle,
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
		0, 1, 0, &lock.overlapped); err != nil {
		_ = file.Close()
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, ErrLocked
		}
		return nil, err
	}
	return lock, nil
}

// Close releases the lock. It is idempotent.
func (l *Lock) Close() error {
	if l == nil {
		return nil
	}
	var err error
	l.once.Do(func() {
		_ = windows.UnlockFileEx(windows.Handle(l.file.Fd()), 0, 1, 0, &l.overlapped)
		err = l.file.Close()
	})
	return err
}
