//go:build windows

package execx

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func isExplicitPath(name string) bool {
	return strings.ContainsAny(name, `\/`) || filepath.VolumeName(name) != ""
}

// resolveExplicitPath makes a path argument absolute against the child's
// working directory and rejects directories and zero-byte App Execution Alias
// stubs, which CreateProcess cannot start.
func resolveExplicitPath(name, dir string) (string, error) {
	path := name
	if filepath.VolumeName(path) == "" && !filepath.IsAbs(path) {
		path = filepath.Join(dir, path)
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		return "", fmt.Errorf("execx: %q is a directory", path)
	}
	if info.Size() == 0 {
		return "", fmt.Errorf("execx: %q is empty, likely an App Execution Alias stub", path)
	}
	return path, nil
}

// searchPath scans PATH for an executable file, appending PATHEXT to a bare
// name. Zero-byte Store aliases are skipped in favour of a real candidate
// later in PATH.
func searchPath(name, dir string, env []string) (string, error) {
	pathValue, ok := lookupEnv(env, "PATH", true)
	if !ok || pathValue == "" {
		return "", fmt.Errorf("execx: %q not found: PATH is not set", name)
	}
	extensions := []string{""}
	if !hasFileExtension(name) {
		extensions = windowsPathExts(env)
	}
	var stub string
	for _, entry := range strings.Split(pathValue, ";") {
		if entry == "" {
			continue
		}
		base := entry
		if !filepath.IsAbs(base) {
			base = filepath.Join(dir, base)
		}
		for _, extension := range extensions {
			candidate := filepath.Join(base, name+extension)
			info, err := os.Stat(candidate)
			if err != nil || info.IsDir() {
				continue
			}
			if info.Size() == 0 {
				if stub == "" {
					stub = candidate
				}
				continue
			}
			return candidate, nil
		}
	}
	if stub != "" {
		return "", fmt.Errorf("execx: %q resolved only to zero-byte file %q, likely an App Execution Alias stub", name, stub)
	}
	return "", fmt.Errorf("execx: %q not found in PATH", name)
}
