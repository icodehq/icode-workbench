package hostdata

import (
	"path/filepath"
	"runtime"
	"strings"
)

// PathKey normalizes a path for uniqueness checks. It is intentionally not
// used in protocol DTOs or domain decisions; it only prevents two rows from
// claiming the same checkout.
func PathKey(path string) string {
	path = filepath.Clean(path)
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		path = filepath.Clean(resolved)
	}
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return path
}
