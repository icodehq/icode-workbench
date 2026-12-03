package session

import (
	"context"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

// State is a session's durable lifecycle state.
type State string

const (
	StateStarting    State = "starting"
	StateLive        State = "live"
	StateExited      State = "exited"
	StateFailed      State = "failed"
	StateUnavailable State = "unavailable"
)

// Active reports whether a session may still own a live process.
func (s State) Active() bool { return s == StateStarting || s == StateLive }

// Terminal reports whether a session is in a non-active state.
func (s State) Terminal() bool { return !s.Active() }

// SessionError is a sanitized, durable or API-facing session error.
type SessionError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *SessionError) Error() string {
	if e == nil {
		return ""
	}
	if e.Code == "" {
		return e.Message
	}
	return e.Code + ": " + e.Message
}

// Worktree is the managed checkout bound to one session.
type Worktree struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Branch  string `json:"branch"`
	BaseOID string `json:"baseOid"`
}

// Snapshot is the API/UI view of a session.
type Snapshot struct {
	ID              string           `json:"id"`
	RepoID          string           `json:"repoId"`
	RepoPath        string           `json:"repoPath"`
	ProviderID      string           `json:"providerId"`
	Harness         string           `json:"harness"`
	Worktree        Worktree         `json:"worktree"`
	State           State            `json:"state"`
	IncarnationID   string           `json:"incarnationId,omitempty"`
	ExitCode        *int             `json:"exitCode"`
	ExitRequested   bool             `json:"exitRequested"`
	Error           *SessionError    `json:"error"`
	ResumeAvailable bool             `json:"resumeAvailable"`
	CreatedAt       time.Time        `json:"createdAt"`
	UpdatedAt       time.Time        `json:"updatedAt"`
	Activity        activity.Summary `json:"activity"`
}

// CreateRequest describes one new isolated session.
type CreateRequest struct {
	RepositoryID   string
	RepositoryPath string
	Harness        string
	ProviderID     string
	StartFrom      string
	Cols           uint16
	Rows           uint16
}

// LaunchResult is returned by Create, Resume, and Restart.
type LaunchResult struct {
	Session  Snapshot
	Warnings []string
}

// RemoveOptions controls the destructive session removal.
type RemoveOptions struct {
	// DeleteBranch force-deletes the session branch after the checkout is
	// removed. The worktree itself is always force-removed.
	DeleteBranch bool
}

// RemoveResult reports what was removed and what was discarded.
type RemoveResult struct {
	SessionID         string
	WorktreeRemoved   bool
	BranchDeleted     bool
	BranchRetained    bool
	BranchDeleteError *SessionError

	DiscardedFiles        int
	DiscardedFilesExact   bool
	DiscardedCommits      int
	DiscardedCommitsExact bool
}

// ProviderResolver resolves a runtime provider configuration by ID. The
// settings layer owns credential storage; session stores only the ID.
type ProviderResolver interface {
	Resolve(ctx context.Context, providerID string) (provider.Config, error)
}

// ProviderResolverFunc adapts a function to ProviderResolver.
type ProviderResolverFunc func(context.Context, string) (provider.Config, error)

func (f ProviderResolverFunc) Resolve(ctx context.Context, providerID string) (provider.Config, error) {
	return f(ctx, providerID)
}

// HarnessDetector detects and describes one harness executable.
type HarnessDetector interface {
	Detect(ctx context.Context, def harness.Definition) (harness.Detection, error)
	Environ() []string
}

// ProviderFiles materializes provider launch files. The scope is the session
// incarnation ID; implementations must return an idempotent cleanup when they
// create disposable files. It is implemented by provider.Materializer and
// replaced by a fake in tests.
type ProviderFiles interface {
	Materialize(ctx context.Context, cfg provider.Config, plan *provider.Plan, scope string) (provider.Materialization, error)
}

// Options configures the session service.
type Options struct {
	// DataDir is the app-owned session data directory. It must be absolute.
	DataDir string
	// DBPath defaults to <DataDir>/sessions.db.
	DBPath string
	// WorktreeRoot defaults to <DataDir>/worktrees.
	WorktreeRoot string
	// ProviderRoot defaults to <DataDir>/providers.
	ProviderRoot string
	// ActivityRoot defaults to <DataDir>/activity.
	ActivityRoot string
	// AgentSessionRoot defaults to <DataDir>/agent-sessions. It holds stable
	// per-session harness conversation directories.
	AgentSessionRoot string
	// MaxPTYSessions defaults to 128.
	MaxPTYSessions int

	ProviderResolver ProviderResolver
	HarnessDetector  HarnessDetector
	ProviderFiles    ProviderFiles

	Now   func() time.Time
	NewID func(prefix string) string
	Warnf func(format string, args ...any)
}
