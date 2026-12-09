package hostdata

import "time"

// Repository is a Git repository registered on a host. Its primary checkout
// is also stored as a Worktree with Kind WorktreeKindPrimary.
type Repository struct {
	ID            string
	Path          string
	PathKey       string
	Name          string
	DefaultBranch string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	Preparation   *RepositoryPreparation
}

// PreparationState is the durable state of a repository's first-commit job.
type PreparationState string

const (
	PreparationPreparing PreparationState = "preparing"
	PreparationReady     PreparationState = "ready"
	PreparationFailed    PreparationState = "failed"
)

// RepositoryPreparation persists the first-commit background job so it can be
// shown to clients, retried, and resumed after a host restart.
type RepositoryPreparation struct {
	State         PreparationState
	Phase         string
	Detail        string
	ErrorCode     string
	ErrorMessage  string
	IdentityName  string
	IdentityEmail string
	Attempts      int
}

// Ready reports whether a repository can be used for worktrees and sessions.
// Repositories created before schema v3 have no preparation row and are ready.
func (r *Repository) Ready() bool {
	return r.Preparation == nil || r.Preparation.State == PreparationReady
}

// WorktreeKind distinguishes the repository's primary checkout from managed
// worktrees created by iCode.
type WorktreeKind string

const (
	WorktreeKindPrimary WorktreeKind = "primary"
	WorktreeKindManaged WorktreeKind = "managed"
)

// WorktreeState is the durable lifecycle state of a worktree.
type WorktreeState string

const (
	WorktreeStateCreating     WorktreeState = "creating"
	WorktreeStateReady        WorktreeState = "ready"
	WorktreeStateRemoving     WorktreeState = "removing"
	WorktreeStateMissing      WorktreeState = "missing"
	WorktreeStateInconsistent WorktreeState = "inconsistent"
)

// Worktree is one checkout of a repository.
type Worktree struct {
	ID          string
	RepoID      string
	Kind        WorktreeKind
	Path        string
	PathKey     string
	Branch      string
	BaseRef     string
	BaseOID     string
	State       WorktreeState
	StateDetail string
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// SessionState is the durable lifecycle state of a session.
type SessionState string

const (
	SessionStateStarting    SessionState = "starting"
	SessionStateLive        SessionState = "live"
	SessionStateExited      SessionState = "exited"
	SessionStateFailed      SessionState = "failed"
	SessionStateUnavailable SessionState = "unavailable"
)

// SessionError is the durable error attached to a session.
type SessionError struct {
	Code    string
	Message string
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

// Active reports whether a session may still own a live process.
func (s SessionState) Active() bool {
	return s == SessionStateStarting || s == SessionStateLive
}

// Terminal reports whether a session is in a non-active state.
func (s SessionState) Terminal() bool { return !s.Active() }

// WorktreeTarget is the narrow reference a session runtime needs: an ID and a
// checkout path. It intentionally carries no Git or session state.
type WorktreeTarget struct {
	ID   string
	Path string
}

// Session is one agent runtime attached to a worktree.
type Session struct {
	ID            string
	WorktreeID    string
	Title         string
	Harness       string
	ProviderID    string
	ApprovalMode  string
	State         SessionState
	IncarnationID string
	ExitCode      *int
	ExitRequested bool
	Error         *SessionError
	ResumeToken   string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	StartedAt     *time.Time
	ExitedAt      *time.Time
	// AttentionAckedAt suppresses terminal attention (failed / unexpected exit)
	// for this session when it is at or after the exit that raised it.
	AttentionAckedAt *time.Time
}

func (s WorktreeState) removable() bool {
	switch s {
	case WorktreeStateReady, WorktreeStateMissing, WorktreeStateInconsistent:
		return true
	default:
		return false
	}
}
