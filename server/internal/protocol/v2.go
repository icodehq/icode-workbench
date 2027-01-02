package protocol

import "time"

// RepoSnapshot is a repository as seen by a client.
type RepoSnapshot struct {
	ID            string                   `json:"id"`
	Path          string                   `json:"path"`
	Name          string                   `json:"name"`
	DefaultBranch string                   `json:"defaultBranch"`
	Available     bool                     `json:"available"`
	Problem       string                   `json:"problem,omitempty"`
	Preparation   *RepoPreparationSnapshot `json:"preparation,omitempty"`
	CreatedAt     time.Time                `json:"createdAt"`
	UpdatedAt     time.Time                `json:"updatedAt"`
}

// WorktreeSnapshot is one checkout under a repository.
type WorktreeSnapshot struct {
	ID          string    `json:"id"`
	RepoID      string    `json:"repoId"`
	Kind        string    `json:"kind"`
	Path        string    `json:"path"`
	Branch      string    `json:"branch"`
	BaseRef     string    `json:"baseRef"`
	BaseOID     string    `json:"baseOid"`
	State       string    `json:"state"`
	StateDetail string    `json:"stateDetail,omitempty"`
	Locked      bool      `json:"locked"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// SessionSnapshot is one session. The worktree is referenced by ID; the host
// overview nests sessions under their worktree.
type SessionSnapshot struct {
	ID             string `json:"id"`
	WorktreeID     string `json:"worktreeId"`
	BotID          string `json:"botId,omitempty"`
	GroupID        string `json:"groupId,omitempty"`
	BotHome        bool   `json:"botHome,omitempty"`
	Archived       bool   `json:"archived,omitempty"`
	Title          string `json:"title"`
	Kind           string `json:"kind"`
	Harness        string `json:"harness"`
	ProviderID     string `json:"providerId"`
	ApprovalMode   string `json:"approvalMode,omitempty"`
	PermissionMode string `json:"permissionMode,omitempty"`
	// Cwd is the worktree-relative starting folder for shell sessions.
	Cwd string `json:"cwd,omitempty"`
	// EffectivePermissionMode reports the mode the adapter actually applied
	// when it differs from the persisted request (for example Claude refusing
	// a live switch). It is only set on PATCH responses.
	EffectivePermissionMode string          `json:"effectivePermissionMode,omitempty"`
	State                   string          `json:"state"`
	IncarnationID           string          `json:"incarnationId,omitempty"`
	ExitCode                *int            `json:"exitCode"`
	ExitRequested           bool            `json:"exitRequested"`
	Error                   *SessionError   `json:"error"`
	ResumeAvailable         bool            `json:"resumeAvailable"`
	ExitedAt                *time.Time      `json:"exitedAt"`
	AttentionAcked          bool            `json:"attentionAcked"`
	CreatedAt               time.Time       `json:"createdAt"`
	UpdatedAt               time.Time       `json:"updatedAt"`
	Activity                ActivitySummary `json:"activity"`
}

// SessionLaunchResult is returned by create/resume/restart.
type SessionLaunchResult struct {
	Session  SessionSnapshot `json:"session"`
	Warnings []string        `json:"warnings"`
}

// SessionListResult is returned by session.list.
type SessionListResult struct {
	Sessions  []SessionSnapshot `json:"sessions"`
	Truncated bool              `json:"truncated"`
}

// RemoveSessionResult reports a removed session. The worktree is retained.
type RemoveSessionResult struct {
	SessionID string `json:"sessionId"`
}

// SessionReadResult reports whether an unread marker was consumed.
type SessionReadResult struct {
	Cleared bool `json:"cleared"`
}

// RemoveWorktreeResult reports a removed checkout.
type RemoveWorktreeResult struct {
	WorktreeID        string `json:"worktreeId"`
	BranchDeleted     bool   `json:"branchDeleted"`
	BranchDeleteError string `json:"branchDeleteError,omitempty"`
}

// BranchSnapshot is one local branch.
type BranchSnapshot struct {
	Name     string `json:"name"`
	FullName string `json:"fullName"`
	OID      string `json:"oid"`
	Head     bool   `json:"head"`
	Local    bool   `json:"local"`
}

// HarnessCapabilities describes observable harness capabilities.
type HarnessCapabilities struct {
	Hook                   bool     `json:"hook"`
	Program                bool     `json:"program"`
	Title                  bool     `json:"title"`
	Plugin                 bool     `json:"plugin"`
	Chat                   bool     `json:"chat"`
	ChatPermissionModes    []string `json:"chatPermissionModes,omitempty"`
	ChatSteer              bool     `json:"chatSteer,omitempty"`
	ChatQuestions          bool     `json:"chatQuestions,omitempty"`
	ChatImages             bool     `json:"chatImages,omitempty"`
	ChatModels             bool     `json:"chatModels,omitempty"`
	ChatCommands           bool     `json:"chatCommands,omitempty"`
	ChatInstructions       bool     `json:"chatInstructions,omitempty"`
	ResumeMode             string   `json:"resumeMode"`
	TerminalTaskCompletion bool     `json:"terminalTaskCompletion"`
}

// HarnessSnapshot is a detected harness. It deliberately excludes executable
// paths and argv.
type HarnessSnapshot struct {
	ID           string              `json:"id"`
	Label        string              `json:"label"`
	Group        string              `json:"group"`
	Status       string              `json:"status"`
	Reason       string              `json:"reason,omitempty"`
	Version      string              `json:"version,omitempty"`
	Capabilities HarnessCapabilities `json:"capabilities"`
}

// HarnessListResult is returned by harness.list.
type HarnessListResult struct {
	Harnesses []HarnessSnapshot `json:"harnesses"`
	Truncated bool              `json:"truncated"`
}

// RepoOverview is a repository with its worktrees.
type RepoOverview struct {
	Repo      RepoSnapshot       `json:"repo"`
	Worktrees []WorktreeOverview `json:"worktrees"`
}

// WorktreeOverview is a worktree with its sessions.
type WorktreeOverview struct {
	Worktree WorktreeSnapshot  `json:"worktree"`
	Sessions []SessionSnapshot `json:"sessions"`
}

// WorkspaceOverview is one host's Repo -> Worktree -> Session tree.
type WorkspaceOverview struct {
	GeneratedAt time.Time      `json:"generatedAt"`
	Repos       []RepoOverview `json:"repos"`
	Warnings    []string       `json:"warnings,omitempty"`
}

// Host event kinds.
const (
	HostEventRepoChanged     = "repo.changed"
	HostEventRepoRemoved     = "repo.removed"
	HostEventWorktreeChanged = "worktree.changed"
	HostEventWorktreeRemoved = "worktree.removed"
	HostEventSessionChanged  = "session.changed"
	HostEventSessionActivity = "session.activity"
	HostEventSessionRemoved  = "session.removed"
	HostEventChat            = "chat.event"
	HostEventLagged          = "lagged"
)

// HostEvent is a snapshot update from one host.
type HostEvent struct {
	Kind      string            `json:"kind"`
	Repo      *RepoSnapshot     `json:"repo,omitempty"`
	Worktree  *WorktreeSnapshot `json:"worktree,omitempty"`
	Session   *SessionSnapshot  `json:"session,omitempty"`
	Chat      []ChatEvent       `json:"chat,omitempty"`
	RemovedID string            `json:"removedId,omitempty"`
	Dropped   int64             `json:"dropped,omitempty"`
}

// Parameters for repository methods.
type RepoIDParams struct {
	RepoID string `json:"repoId"`
}

type RepoAddParams struct {
	Path          string `json:"path"`
	Name          string `json:"name,omitempty"`
	DefaultBranch string `json:"defaultBranch,omitempty"`
}

// RepoUpdateParams updates a repository's display name and/or default branch.
// Fields are optional; omitted fields are left unchanged. Name-only requests
// keep the original repo.update wire shape for older clients.
type RepoUpdateParams struct {
	RepoID        string  `json:"repoId"`
	Name          *string `json:"name,omitempty"`
	DefaultBranch *string `json:"defaultBranch,omitempty"`
}

// Params and results for worktree methods.
type WorktreeListParams struct {
	RepoID string `json:"repoId,omitempty"`
}

type WorktreeIDParams struct {
	WorktreeID string `json:"worktreeId"`
}

type WorktreeAddParams struct {
	RepoID  string `json:"repoId"`
	Branch  string `json:"branch,omitempty"`
	BaseRef string `json:"baseRef,omitempty"`
}

type WorktreeRemoveParams struct {
	WorktreeID     string `json:"worktreeId"`
	DeleteBranch   bool   `json:"deleteBranch"`
	RemoveSessions bool   `json:"removeSessions"`
	// RequireMergedAndClean refuses removal unless the checkout is clean and
	// its branch is merged into the recorded base ref or the repository
	// default branch. Used by unattended worker worktree cleanup.
	RequireMergedAndClean bool `json:"requireMergedAndClean,omitempty"`
}

// WorktreeRemovalPreview describes what removing a worktree would discard.
type WorktreeRemovalPreview struct {
	PathExists      bool   `json:"pathExists"`
	DirtyFiles      int    `json:"dirtyFiles"`
	DirtyExact      bool   `json:"dirtyExact"`
	UnmergedCommits int    `json:"unmergedCommits"`
	Branch          string `json:"branch"`
	BranchExists    bool   `json:"branchExists"`
	SessionCount    int    `json:"sessionCount"`
}

type BranchListParams struct {
	RepoID         string `json:"repoId"`
	IncludeRemotes bool   `json:"includeRemotes,omitempty"`
}

type RepoListResult struct {
	Repositories []RepoSnapshot `json:"repositories"`
}

type WorktreeListResult struct {
	Worktrees []WorktreeSnapshot `json:"worktrees"`
	Truncated bool               `json:"truncated"`
}

type BranchListResult struct {
	Branches  []BranchSnapshot `json:"branches"`
	Truncated bool             `json:"truncated"`
}

// Session parameters for the host model.
type SessionListParams struct {
	WorktreeID string `json:"worktreeId,omitempty"`
}

type SessionCreateParams struct {
	WorktreeID string `json:"worktreeId"`
	Title      string `json:"title,omitempty"`
	Kind       string `json:"kind,omitempty"`
	Harness    string `json:"harness"`
	// ProviderID is optional; empty starts the harness on the machine's own
	// CLI configuration.
	ProviderID     string `json:"providerId,omitempty"`
	ApprovalMode   string `json:"approvalMode,omitempty"`
	PermissionMode string `json:"permissionMode,omitempty"`
	// Cwd is an optional worktree-relative folder for a shell terminal.
	Cwd  string `json:"cwd,omitempty"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

type SessionUpdateParams struct {
	SessionID      string  `json:"sessionId"`
	Title          string  `json:"title,omitempty"`
	PermissionMode *string `json:"permissionMode,omitempty"`
}

// Host subscription methods.
type HostSubscribeParams struct {
	StreamID string `json:"streamId"`
}

type HostSubscribeResult struct {
	Subscribed bool `json:"subscribed"`
}
