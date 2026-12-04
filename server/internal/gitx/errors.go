package gitx

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Sentinel errors for errors.Is. Command failures carry a *CommandError that
// wraps one or more of these.
var (
	ErrGitUnavailable         = errors.New("gitx: git unavailable")
	ErrUnsupportedGit         = errors.New("gitx: unsupported git version")
	ErrNotRepository          = errors.New("gitx: not a git repository")
	ErrBareRepository         = errors.New("gitx: bare repository")
	ErrNotWorktree            = errors.New("gitx: not a worktree")
	ErrInvalidArgument        = errors.New("gitx: invalid argument")
	ErrNotFound               = errors.New("gitx: not found")
	ErrRefNotFound            = errors.New("gitx: ref not found")
	ErrRefMoved               = errors.New("gitx: ref moved")
	ErrUnresolved             = errors.New("gitx: unresolved conflicts")
	ErrNoOperation            = errors.New("gitx: no operation in progress")
	ErrBisectInProgress       = errors.New("gitx: bisect in progress")
	ErrDirtyWorktree          = errors.New("gitx: worktree is dirty")
	ErrNothingToCommit        = errors.New("gitx: nothing to commit")
	ErrNoUpstream             = errors.New("gitx: no upstream")
	ErrNoRemote               = errors.New("gitx: no remote")
	ErrAuth                   = errors.New("gitx: authentication failed")
	ErrProxy                  = errors.New("gitx: proxy failure")
	ErrNetwork                = errors.New("gitx: network failure")
	ErrNonFastForward         = errors.New("gitx: non-fast-forward")
	ErrDiverged               = errors.New("gitx: branches diverged")
	ErrPushRejected           = errors.New("gitx: push rejected")
	ErrBranchInUse            = errors.New("gitx: branch checked out in another worktree")
	ErrBranchUnmerged         = errors.New("gitx: branch has unmerged commits")
	ErrWorktreeLocked         = errors.New("gitx: worktree locked")
	ErrWorktreeCreate         = errors.New("gitx: worktree could not be created")
	ErrWorktreeInconsistent   = errors.New("gitx: worktree inconsistent")
	ErrOutsideWorktree        = errors.New("gitx: path outside worktree")
	ErrIndexLocked            = errors.New("gitx: index is locked")
	ErrStreamingUnsupported   = errors.New("gitx: runner does not support streaming")
	ErrStaleStatus            = errors.New("gitx: worktree changed since the snapshot")
	ErrIdentityMissing        = errors.New("gitx: git identity missing")
	ErrCloneDestinationExists = errors.New("gitx: clone destination exists")
	ErrCloneInvalidName       = errors.New("gitx: invalid clone name")
	ErrAmbiguousMutation      = errors.New("gitx: mutation outcome is ambiguous")
	ErrOutputTruncated        = errors.New("gitx: output truncated")
)

// Class identifies the concurrency and error class of an operation.
type Class int

const (
	ClassObserve Class = iota
	ClassMutate
	ClassRef
	ClassIntegration
	ClassNetwork
)

func (c Class) String() string {
	switch c {
	case ClassObserve:
		return "observe"
	case ClassMutate:
		return "mutate"
	case ClassRef:
		return "ref"
	case ClassIntegration:
		return "integration"
	case ClassNetwork:
		return "network"
	default:
		return "unknown"
	}
}

// CommandError reports a Git invocation that failed unexpectedly.
type CommandError struct {
	Class    Class
	Op       string
	ExitCode int
	Stderr   string // credential-redacted and bounded
	Err      error
}

func (e *CommandError) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("gitx: %s: %v", e.Op, e.Err)
	}
	if e.Stderr != "" {
		return fmt.Sprintf("gitx: %s failed (exit %d): %s", e.Op, e.ExitCode, e.Stderr)
	}
	return fmt.Sprintf("gitx: %s failed (exit %d)", e.Op, e.ExitCode)
}

// Unwrap exposes the wrapped sentinel(s).
func (e *CommandError) Unwrap() error { return e.Err }

// PathError reports an invalid or unsafe repository-relative path.
type PathError struct {
	Path   string
	Reason string
}

func (e *PathError) Error() string {
	return fmt.Sprintf("gitx: invalid path %q: %s", e.Path, e.Reason)
}

// Is reports errors.Is(err, ErrOutsideWorktree).
func (e *PathError) Is(target error) bool { return target == ErrOutsideWorktree }

// UnresolvedError reports conflicts that must be resolved before continuing.
type UnresolvedError struct {
	Files []string
}

func (e *UnresolvedError) Error() string {
	return fmt.Sprintf("gitx: %d unresolved conflict(s)", len(e.Files))
}

// Is reports errors.Is(err, ErrUnresolved).
func (e *UnresolvedError) Is(target error) bool { return target == ErrUnresolved }

var urlCredentialPattern = regexp.MustCompile(`([A-Za-z][A-Za-z0-9+.-]*://)[^/\s@]+@`)

// redactCredentials removes userinfo from URLs so errors and progress details
// never leak tokens.
func redactCredentials(text string) string {
	return urlCredentialPattern.ReplaceAllString(text, "${1}***@")
}

// boundedDetail redacts and caps a Git stderr tail for display.
func boundedDetail(text string, max int) string {
	text = redactCredentials(text)
	if max <= 0 || len(text) <= max {
		return strings.TrimSpace(text)
	}
	text = text[len(text)-max:]
	for len(text) > 0 && !utf8.RuneStart(text[0]) {
		text = text[1:]
	}
	return strings.TrimSpace(text)
}

// withSentinel wraps err so both sentinel and err remain visible to errors.Is.
func withSentinel(sentinel, err error) error {
	if err == nil {
		return sentinel
	}
	return fmt.Errorf("%w: %w", sentinel, err)
}
