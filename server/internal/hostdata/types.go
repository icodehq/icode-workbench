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

// SessionKind distinguishes a terminal PTY session from a structured chat.
type SessionKind string

const (
	SessionKindTerminal SessionKind = "terminal"
	SessionKindChat     SessionKind = "chat"
)

// ChatPermissionMode is the per-chat approval policy. It mirrors Orca's
// ask / accept-edits / auto / full-access choices and is separate from the
// terminal approval_mode column.
type ChatPermissionMode string

const (
	ChatPermissionAsk         ChatPermissionMode = "ask"
	ChatPermissionAcceptEdits ChatPermissionMode = "accept-edits"
	ChatPermissionAuto        ChatPermissionMode = "auto"
	ChatPermissionFullAccess  ChatPermissionMode = "full-access"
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

// WorktreeDirectory is one resolved directory inside a ready worktree.
// Relative is the canonical worktree-relative slash path (empty for the root);
// Path is the absolute host directory used as a process working directory.
type WorktreeDirectory struct {
	WorktreeID string
	Relative   string
	Path       string
}

// Bot is one global assistant identity with a private workspace on this host.
type Bot struct {
	ID                   string
	Name                 string
	Role                 string
	AvatarShape          string
	AvatarColor          string
	AvatarSprite         string
	AvatarAccent         string
	Harness              string
	ProviderID           string
	PermissionMode       string
	Model                string
	Instructions         string
	WorkspacePath        string
	WorkspacePathKey     string
	WorkspaceManaged     bool
	CoordinatorApprovals bool
	ManageBotsEnabled    bool
	ManageBotsMaxSubBots int
	ManageBotsMaxDepth   int
	CreatedByHostID      string
	CreatedByBotID       string
	CreatedAt            time.Time
	UpdatedAt            time.Time
}

// GroupWorkspace is the shared folder for one Bot group room on this host.
// Folder is the `group-<slug>` directory name under the bots workspace root.
type GroupWorkspace struct {
	ID               string
	Name             string
	Folder           string
	WorkspacePath    string
	WorkspacePathKey string
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

// Session is one agent runtime attached to a worktree or a Bot workspace.
type Session struct {
	ID         string
	WorktreeID string
	BotID      string
	// GroupID marks a Bot group room seat session. Seats are hidden from the
	// Bot's Home chat list but still belong to the Bot for cleanup.
	GroupID string
	BotHome bool
	// Archived hides a Bot chat from the active conversation list. The row
	// (and its transcript) stays in storage.
	Archived      bool
	Title         string
	Kind          SessionKind
	Harness       string
	ProviderID    string
	ApprovalMode  string
	Cwd           string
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

// ChatSession is the chat-specific half of a session row.
type ChatSession struct {
	SessionID      string
	ProviderHandle string
	PermissionMode ChatPermissionMode
	Model          string
}

// ChatTurn is one prompt and its durable outcome.
type ChatTurn struct {
	TurnID          string
	SessionID       string
	IncarnationID   string
	State           string
	Prompt          string
	AttachmentsJSON string
	StopReason      string
	ErrorCode       string
	ErrorMessage    string
	UsageJSON       string
	Origin          string
	OriginRef       string
	StartedAt       time.Time
	EndedAt         *time.Time
}

// ChatItem is one durable transcript item.
type ChatItem struct {
	Ordinal       int64
	SessionID     string
	IncarnationID string
	TurnID        string
	BridgeSeq     int64
	ItemKey       string
	Kind          string
	Payload       string
	AgentID       string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// ChatTurnAttachment is one image attachment recorded with a sent turn.
type ChatTurnAttachment struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name"`
	Mime         string `json:"mime"`
	Size         int64  `json:"size"`
}

// ChatAttachment is one uploaded file staged for a chat prompt.
type ChatAttachment struct {
	AttachmentID string
	SessionID    string
	Name         string
	Mime         string
	Size         int64
	Path         string
	State        string
	CreatedAt    time.Time
}

// ChatQueueItem is one host-owned prompt waiting for the active turn to end.
type ChatQueueItem struct {
	QueueID     string
	SessionID   string
	Position    int64
	Text        string
	Attachments []string
	State       string
	Author      string
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// ChatRequest is one persisted permission or question request.
type ChatRequest struct {
	RequestID     string
	SessionID     string
	IncarnationID string
	TurnID        string
	Kind          string
	Payload       string
	State         string
	Response      string
	CreatedAt     time.Time
	ResolvedAt    *time.Time
}
