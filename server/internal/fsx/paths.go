package fsx

import (
	"fmt"
	"path/filepath"
	"strings"
)

// validatePath enforces the workspace-relative slash-path contract. allowRoot
// permits "" (the workspace root); every other operation rejects it.
func validatePath(path string, allowRoot bool, platform string, maxBytes int) (string, error) {
	if path == "" {
		if allowRoot {
			return "", nil
		}
		return "", invalidPath(path, "path must not be empty")
	}
	if len(path) > maxBytes {
		return "", invalidPath(path, "path is too long")
	}
	if strings.IndexByte(path, 0) >= 0 {
		return "", invalidPath(path, "path must not contain NUL")
	}
	if strings.Contains(path, `\`) {
		return "", invalidPath(path, "path must use forward slashes")
	}
	if strings.HasPrefix(path, "/") {
		return "", invalidPath(path, "path must be workspace-relative")
	}
	if len(path) >= 2 && isASCIIAlpha(path[0]) && path[1] == ':' {
		return "", invalidPath(path, "path must be workspace-relative")
	}
	if platform == "windows" {
		if err := validateWindowsPath(path); err != nil {
			return "", err
		}
	}
	for _, segment := range strings.Split(path, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return "", invalidPath(path, "path must not contain empty, '.', or '..' segments")
		}
	}
	return path, nil
}

func validateWindowsPath(path string) error {
	for i := 0; i < len(path); i++ {
		c := path[i]
		if c < 0x20 || strings.ContainsRune(`<>:"|?*`, rune(c)) {
			return invalidPath(path, "path contains a character Windows rejects")
		}
	}
	for _, segment := range strings.Split(path, "/") {
		if strings.HasSuffix(segment, ".") || strings.HasSuffix(segment, " ") {
			return invalidPath(path, "Windows names must not end in a dot or space")
		}
		base := segment
		if dot := strings.IndexByte(base, '.'); dot >= 0 {
			base = base[:dot]
		}
		if isWindowsReservedName(base) {
			return invalidPath(path, "path uses a reserved Windows device name")
		}
	}
	return nil
}

func isWindowsReservedName(name string) bool {
	switch strings.ToUpper(name) {
	case "CON", "PRN", "AUX", "NUL":
		return true
	}
	upper := strings.ToUpper(name)
	if len(upper) == 4 && (strings.HasPrefix(upper, "COM") || strings.HasPrefix(upper, "LPT")) {
		return upper[3] >= '1' && upper[3] <= '9'
	}
	return false
}

func invalidPath(path, reason string) error {
	return &PathError{Op: "validate", Path: path, Err: fmt.Errorf("%w: %s", ErrInvalidArgument, reason)}
}

// rootName converts a validated slash path to the spelling Root expects.
func rootName(rel string) string {
	if rel == "" {
		return "."
	}
	return filepath.FromSlash(rel)
}

// joinRel joins a directory and one child name with forward slashes.
func joinRel(dir, name string) string {
	if dir == "" {
		return name
	}
	return dir + "/" + name
}

func parentRel(rel string) string {
	if i := strings.LastIndexByte(rel, '/'); i >= 0 {
		return rel[:i]
	}
	return ""
}

func baseRel(rel string) string {
	if i := strings.LastIndexByte(rel, '/'); i >= 0 {
		return rel[i+1:]
	}
	return rel
}

// resolvedRelPath resolves contained symlinks and returns the canonical
// worktree-relative slash path. It refuses any target outside root.
func resolvedRelPath(root, rel string) (string, error) {
	absolute := root
	if rel != "" {
		absolute = filepath.Join(root, filepath.FromSlash(rel))
	}
	canonical, err := canonicalPath(absolute)
	if err != nil {
		return "", err
	}
	relative, err := filepath.Rel(root, canonical)
	if err != nil {
		return "", err
	}
	relative = filepath.ToSlash(relative)
	if relative == "." {
		return "", nil
	}
	if relative == ".." || strings.HasPrefix(relative, "../") || filepath.IsAbs(relative) {
		return "", fmt.Errorf("%w: symlink resolves outside workspace", ErrOutsideWorkspace)
	}
	return relative, nil
}

// isUnder reports whether child is parent or a descendant of parent.
func isUnder(parent, child string) bool {
	if parent == "" {
		return true
	}
	return child == parent || strings.HasPrefix(child, parent+"/")
}

// canonicalKey is the workspace registry key: cleaned absolute path, lowercased
// on Windows so the same checkout cannot be opened twice with different casing.
func canonicalKey(path, platform string) string {
	clean := filepath.Clean(path)
	if platform == "windows" {
		clean = strings.ToLower(clean)
	}
	return clean
}

// validateRoot validates an absolute workspace root.
func validateRoot(root, platform string) (string, error) {
	if root == "" {
		return "", &PathError{Op: "open", Err: fmt.Errorf("%w: root must not be empty", ErrInvalidArgument)}
	}
	if !isAbsForPlatform(root, platform) {
		return "", &PathError{Op: "open", Path: root, Err: fmt.Errorf("%w: root must be absolute", ErrInvalidArgument)}
	}
	if strings.IndexByte(root, 0) >= 0 {
		return "", &PathError{Op: "open", Path: root, Err: fmt.Errorf("%w: root must not contain NUL", ErrInvalidArgument)}
	}
	return root, nil
}

func isAbsForPlatform(path, platform string) bool {
	if platform == "windows" {
		if strings.HasPrefix(path, `\\`) || strings.HasPrefix(path, "//") {
			return true
		}
		return len(path) >= 3 && isASCIIAlpha(path[0]) && path[1] == ':' &&
			(path[2] == '\\' || path[2] == '/')
	}
	return strings.HasPrefix(path, "/")
}

func isASCIIAlpha(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}
