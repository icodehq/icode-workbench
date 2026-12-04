package gitx

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// NetworkOptions injects per-operation Git configuration and environment.
// Credential helpers use it; callers must never put secrets in argv.
type NetworkOptions struct {
	GitOptions []string
	Env        map[string]string
}

// CloneInput describes a clone onto the local host.
type CloneInput struct {
	URL     string
	Parent  string
	Name    string
	Options NetworkOptions
}

// CloneResult returns both handles for the new checkout.
type CloneResult struct {
	Repository  *Repository
	Worktree    *Worktree
	Destination string
}

var windowsReservedName = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$`)

// Clone clones a repository into parent/name using host credentials.
func (e *Engine) Clone(ctx context.Context, in CloneInput, progress ProgressFunc) (*CloneResult, error) {
	if err := validateCloneURL(in.URL); err != nil {
		return nil, err
	}
	if err := validateCloneName(in.Name); err != nil {
		return nil, err
	}
	parent, err := filepath.Abs(in.Parent)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	info, statErr := e.opts.Host.Stat(parent)
	if statErr != nil || !info.IsDir() {
		return nil, fmt.Errorf("%w: parent %s is not a directory", ErrInvalidArgument, in.Parent)
	}
	if isRootOrHome(parent) {
		return nil, fmt.Errorf("%w: choose a destination folder, not a filesystem root or home directory", ErrInvalidArgument)
	}
	dest := filepath.Join(parent, in.Name)
	if !isStrictDescendant(parent, dest) {
		return nil, fmt.Errorf("%w: destination is outside the parent folder", ErrInvalidArgument)
	}
	if len(dest) > 4096 {
		return nil, fmt.Errorf("%w: destination path is too long", ErrInvalidArgument)
	}
	if _, existsErr := e.opts.Host.Stat(dest); existsErr == nil {
		return nil, fmt.Errorf("%w: destination %s already exists", ErrCloneDestinationExists, dest)
	}

	args := append([]string{}, in.Options.GitOptions...)
	args = append(args, "clone", "--progress", "--", in.URL, dest)
	cmd := e.withLongPaths(e.cmd(ClassNetwork, "clone", args...))
	cmd.timeout = e.opts.CloneTimeout
	if len(in.Options.Env) > 0 {
		cmd.env = in.Options.Env
	}
	assembler := newProgressAssembler(progress)
	_, runErr := e.runStream(ctx, parent, cmd, execx.StreamHandlers{Stderr: assembler.Write})
	if runErr != nil {
		cleanupCloneDestination(dest)
		return nil, classifyNetworkFailure(runErr, "clone")
	}

	if info, err := e.opts.Host.Stat(dest); err != nil || !info.IsDir() {
		return nil, fmt.Errorf("%w: the clone finished but the destination is missing", ErrNetwork)
	}
	repo, err := e.OpenRepository(ctx, dest)
	if err != nil {
		return nil, err
	}
	wt, err := e.OpenWorktree(ctx, dest)
	if err != nil {
		return nil, err
	}
	return &CloneResult{Repository: repo, Worktree: wt, Destination: dest}, nil
}

func validateCloneURL(url string) error {
	if url == "" || url != strings.TrimSpace(url) || len(url) > 4096 {
		return fmt.Errorf("%w: clone URL", ErrInvalidArgument)
	}
	if strings.HasPrefix(url, "-") {
		return fmt.Errorf("%w: clone URL", ErrInvalidArgument)
	}
	for _, r := range url {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("%w: clone URL contains control characters", ErrInvalidArgument)
		}
	}
	lower := strings.ToLower(url)
	if strings.HasPrefix(lower, "ext::") || strings.HasPrefix(lower, "fd::") {
		return fmt.Errorf("%w: clone URL scheme is not allowed", ErrInvalidArgument)
	}
	return nil
}

func validateCloneName(name string) error {
	if len(name) < 1 || len(name) > 200 {
		return fmt.Errorf("%w: clone name length", ErrCloneInvalidName)
	}
	if name != strings.TrimSpace(name) {
		return fmt.Errorf("%w: clone name has surrounding whitespace", ErrCloneInvalidName)
	}
	if name == "." || name == ".." {
		return fmt.Errorf("%w: clone name %q", ErrCloneInvalidName, name)
	}
	if strings.ContainsAny(name, `\/`) || strings.ContainsAny(name, "\x00\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a\x0b\x0c\x0d\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f\x7f") {
		return fmt.Errorf("%w: clone name contains an invalid character", ErrCloneInvalidName)
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return fmt.Errorf("%w: clone name must not end with '.' or a space", ErrCloneInvalidName)
	}
	if windowsReservedName.MatchString(name) {
		return fmt.Errorf("%w: clone name %q is reserved on Windows", ErrCloneInvalidName, name)
	}
	return nil
}

func isRootOrHome(path string) bool {
	cleaned := filepath.Clean(path)
	if cleaned == string(filepath.Separator) {
		return true
	}
	if volume := filepath.VolumeName(cleaned); volume != "" && cleaned == volume+string(filepath.Separator) {
		return true
	}
	if home, err := os.UserHomeDir(); err == nil && strings.EqualFold(cleaned, filepath.Clean(home)) {
		return true
	}
	return false
}

func isStrictDescendant(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	if err != nil {
		return false
	}
	if rel == "" || rel == "." || rel == ".." || filepath.IsAbs(rel) {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// cleanupCloneDestination removes only an empty destination or one containing
// nothing but .git. Any other partial directory is left for the user.
func cleanupCloneDestination(dest string) {
	info, err := os.Stat(dest)
	if err != nil || !info.IsDir() {
		return
	}
	entries, err := os.ReadDir(dest)
	if err != nil {
		return
	}
	if len(entries) == 0 || (len(entries) == 1 && entries[0].Name() == ".git") {
		_ = os.RemoveAll(dest)
	}
}

// LsRemote checks that a clone URL is reachable with the supplied options.
// Authenticated clones use it as a preflight so bad credentials fail before a
// long transfer starts.
func (e *Engine) LsRemote(ctx context.Context, url string, options NetworkOptions) error {
	if err := validateCloneURL(url); err != nil {
		return err
	}
	args := append([]string{}, options.GitOptions...)
	args = append(args, "ls-remote", "--", url, "HEAD")
	cmd := e.cmd(ClassNetwork, "ls-remote", args...)
	if len(options.Env) > 0 {
		cmd.env = options.Env
	}
	if _, err := e.run(ctx, e.opts.ProbeDir, cmd); err != nil {
		return classifyNetworkFailure(err, "ls-remote")
	}
	return nil
}
