//go:build !windows

package fsx

import "path/filepath"

// canonicalPath resolves symlinks and returns the real absolute path.
func canonicalPath(path string) (string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(absolute)
}
