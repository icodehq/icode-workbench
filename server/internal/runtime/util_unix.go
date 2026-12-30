//go:build !windows

package runtime

import (
	"crypto/sha256"
	"errors"
	"os"
	"syscall"
)

func probeLock(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer file.Close()
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("lock held")
	}
	_ = syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
	return nil
}

func sha256Sum(data []byte) [32]byte { return sha256.Sum256(data) }
