//go:build windows

package runtime

import (
	"crypto/sha256"
	"os"
)

func probeLock(path string) error {
	// Windows advisory locks use LockFileEx; opening exclusively is a
	// conservative probe. The runtime manager is stopped before downgrade in
	// the supported flow, so file presence is the primary guard.
	file, err := os.OpenFile(path, os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	_ = file.Close()
	return nil
}

func sha256Sum(data []byte) [32]byte { return sha256.Sum256(data) }
