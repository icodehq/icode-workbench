//go:build !windows

package storage

import "syscall"

// AvailableBytes returns the free bytes available to the caller on the volume
// containing path.
func AvailableBytes(path string) (int64, error) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, err
	}
	return int64(stat.Bavail) * int64(stat.Bsize), nil
}
