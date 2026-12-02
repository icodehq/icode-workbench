//go:build windows

package fsx

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// canonicalPath returns the final DOS path for an existing file or directory.
// GetFinalPathNameByHandle expands 8.3 short names and normalizes case, which
// keeps watch-root spellings stable (libuv/fsnotify are sensitive to them).
// Missing targets fall back to EvalSymlinks and report their error.
func canonicalPath(path string) (string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	file, err := os.Open(absolute)
	if err != nil {
		return filepath.EvalSymlinks(absolute)
	}
	defer file.Close()

	buffer := make([]uint16, 512)
	for {
		n, err := windows.GetFinalPathNameByHandle(windows.Handle(file.Fd()), &buffer[0], uint32(len(buffer)), 0)
		if err != nil {
			return filepath.EvalSymlinks(absolute)
		}
		if int(n) < len(buffer) {
			return stripLongPathPrefix(windows.UTF16ToString(buffer[:n])), nil
		}
		buffer = make([]uint16, n+1)
	}
}

func stripLongPathPrefix(path string) string {
	if strings.HasPrefix(path, `\\?\UNC\`) {
		return `\\` + path[len(`\\?\UNC\`):]
	}
	if strings.HasPrefix(path, `\\?\`) {
		remainder := path[len(`\\?\`):]
		if len(remainder) >= 3 && remainder[1] == ':' && (remainder[2] == '\\' || remainder[2] == '/') {
			return remainder
		}
	}
	return path
}
