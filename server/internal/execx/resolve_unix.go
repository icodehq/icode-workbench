//go:build !windows

package execx

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func isExplicitPath(name string) bool {
	return strings.Contains(name, "/")
}

// resolveExplicitPath makes a path argument absolute against the child's
// working directory. Existence and permissions are left to Start, which
// reports them as a StartError.
func resolveExplicitPath(name, dir string) (string, error) {
	if filepath.IsAbs(name) {
		return name, nil
	}
	return filepath.Join(dir, name), nil
}

// searchPath scans PATH for an executable regular file. Empty entries are
// skipped and relative entries resolve against the child's working directory,
// not the host process's.
func searchPath(name, dir string, env []string) (string, error) {
	pathValue, ok := LookupEnv(env, "PATH")
	if !ok || pathValue == "" {
		return "", fmt.Errorf("execx: %q not found: PATH is not set", name)
	}
	for _, entry := range strings.Split(pathValue, ":") {
		if entry == "" {
			continue
		}
		base := entry
		if !filepath.IsAbs(base) {
			base = filepath.Join(dir, base)
		}
		candidate := filepath.Join(base, name)
		if isExecutableFile(candidate) {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("execx: %q not found in PATH", name)
}

// isExecutableFile reports whether path is a regular file with an execute bit.
// A zero-byte file with the execute bit is legitimate on POSIX.
func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	return info.Mode().Perm()&0o111 != 0
}
