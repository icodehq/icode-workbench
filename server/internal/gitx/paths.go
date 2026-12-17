package gitx

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	oidPattern   = regexp.MustCompile(`^[0-9a-fA-F]{4,64}$`)
	drivePattern = regexp.MustCompile(`^[A-Za-z]:`)
)

// validateRelativePath enforces the repository-relative path contract. Git
// pathspecs are slash-based on every platform; backslashes are rejected.
func validateRelativePath(p string) error {
	if p == "" {
		return &PathError{Path: p, Reason: "must not be empty"}
	}
	if len(p) > 4096 {
		return &PathError{Path: p, Reason: "exceeds 4096 characters"}
	}
	if strings.IndexByte(p, 0) >= 0 {
		return &PathError{Path: p, Reason: "must not contain NUL"}
	}
	if strings.HasPrefix(p, "-") {
		return &PathError{Path: p, Reason: "must not start with '-'"}
	}
	if strings.HasPrefix(p, "/") || strings.HasPrefix(p, `\`) {
		return &PathError{Path: p, Reason: "must not be absolute"}
	}
	if drivePattern.MatchString(p) {
		return &PathError{Path: p, Reason: "must not include a drive"}
	}
	if strings.IndexByte(p, '\\') >= 0 {
		return &PathError{Path: p, Reason: "must use '/' separators"}
	}
	for _, segment := range strings.Split(p, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return &PathError{Path: p, Reason: "must not contain empty, '.', or '..' segments"}
		}
	}
	return nil
}

// internalTempPath reports whether a path contains an fsx writer staging
// component. Such files exist only during a write or upload finalize and should
// never surface as untracked changes.
func internalTempPath(path string) bool {
	for _, segment := range strings.Split(path, "/") {
		if strings.Contains(segment, ".icode-write-") {
			return true
		}
	}
	return false
}

// validateRev rejects revisions that could be mistaken for options.
func validateRev(rev string) error {
	if rev == "" {
		return fmt.Errorf("%w: revision must not be empty", ErrInvalidArgument)
	}
	if strings.HasPrefix(rev, "-") {
		return fmt.Errorf("%w: revision must not start with '-'", ErrInvalidArgument)
	}
	if strings.ContainsAny(rev, "\x00\n\r") {
		return fmt.Errorf("%w: revision contains an invalid character", ErrInvalidArgument)
	}
	return nil
}

func validateOID(oid string) error {
	if !oidPattern.MatchString(oid) {
		return fmt.Errorf("%w: %q is not an object id", ErrInvalidArgument, oid)
	}
	return nil
}

// validateRef requires a full ref (refs/...) so callers can never inject a
// revision expression into update-ref.
func validateRef(ref string) error {
	if err := validateRev(ref); err != nil {
		return err
	}
	if !strings.HasPrefix(ref, "refs/") {
		return fmt.Errorf("%w: %q is not a full ref", ErrInvalidArgument, ref)
	}
	if strings.Contains(ref, "..") || strings.Contains(ref, "@{") {
		return fmt.Errorf("%w: %q is not a valid ref", ErrInvalidArgument, ref)
	}
	return nil
}

// resolvePath joins a possibly-relative Git path against base.
func resolvePath(base, p string) string {
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Clean(filepath.Join(base, p))
}

// canonicalKey produces the registry key for a repository or worktree.
func canonicalKey(host Host, path, platform string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	abs = filepath.Clean(abs)
	if resolved, err := host.EvalSymlinks(abs); err == nil {
		abs = resolved
	}
	if platform == "windows" {
		abs = strings.ToLower(abs)
	}
	return abs
}

// samePath compares two paths by file identity when both exist, falling back to
// cleaned spelling (case-insensitive on Windows).
func samePath(host Host, a, b, platform string) bool {
	infoA, errA := host.Stat(a)
	infoB, errB := host.Stat(b)
	if errA == nil && errB == nil {
		return os.SameFile(infoA, infoB)
	}
	if platform == "windows" {
		return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
	}
	return filepath.Clean(a) == filepath.Clean(b)
}
