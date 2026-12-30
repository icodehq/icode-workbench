package session

import (
	"context"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/harness/trust"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

// State is a session's durable lifecycle state.
type State = hostdata.SessionState

const (
	StateStarting    State = hostdata.SessionStateStarting
	StateLive        State = hostdata.SessionStateLive
	StateExited      State = hostdata.SessionStateExited
	StateFailed      State = hostdata.SessionStateFailed
	StateUnavailable State = hostdata.SessionStateUnavailable
)

// SessionError is a sanitized, durable or API-facing session error.
type SessionError = hostdata.SessionError

// WorktreeTarget is the narrow reference the session runtime needs.
type WorktreeTarget = hostdata.WorktreeTarget

// BotWorkspaceTarget is the Bot workspace path and latest instructions.
type BotWorkspaceTarget struct {
	Path         string
	Instructions string
	ManageBots   bool
}

// BotWorkspaceResolver resolves a Bot workspace and its Instructions. It is
// implemented by the bot service and injected by the host.
type BotWorkspaceResolver interface {
	ResolveBotWorkspace(ctx context.Context, botID string) (BotWorkspaceTarget, error)
}

// GroupWorkspaceResolver resolves a group room seat's workspace and composed
// instructions. Room-host members run in the shared room folder; members on
// other hosts keep their own Bot workspace.
type GroupWorkspaceResolver interface {
	ResolveGroupWorkspace(ctx context.Context, groupID, botID, roomName string) (BotWorkspaceTarget, error)
}

// WorktreeResolver validates a worktree and resolves directories inside it.
// It is implemented by workspace and injected by the host.
type WorktreeResolver interface {
	ResolveForSession(ctx context.Context, worktreeID string) (WorktreeTarget, error)
	ResolveSessionDirectory(ctx context.Context, worktreeID, cwd string) (hostdata.WorktreeDirectory, error)
}

// TrustPreparer seeds the harness's per-folder trust record. It is injected by
// the host; nil disables seeding so unit tests never touch the real home.
type TrustPreparer interface {
	Prepare(ctx context.Context, req trust.Request) error
}

// Snapshot is the API/UI view of a session.
type Snapshot struct {
	ID              string             `json:"id"`
	WorktreeID      string             `json:"worktreeId"`
	BotID           string             `json:"botId,omitempty"`
	GroupID         string             `json:"groupId,omitempty"`
	BotHome         bool               `json:"botHome,omitempty"`
	Archived        bool               `json:"archived,omitempty"`
	Title           string             `json:"title"`
	Kind            Kind               `json:"kind"`
	Harness         string             `json:"harness"`
	ProviderID      string             `json:"providerId"`
	ApprovalMode    string             `json:"approvalMode,omitempty"`
	PermissionMode  ChatPermissionMode `json:"permissionMode,omitempty"`
	Cwd             string             `json:"cwd,omitempty"`
	State           State              `json:"state"`
	IncarnationID   string             `json:"incarnationId,omitempty"`
	ExitCode        *int               `json:"exitCode"`
	ExitRequested   bool               `json:"exitRequested"`
	Error           *SessionError      `json:"error"`
	ResumeAvailable bool               `json:"resumeAvailable"`
	// ExitedAt is the last terminal transition, for attention ages.
	ExitedAt *time.Time `json:"exitedAt"`
	// AttentionAcked suppresses terminal attention (failed / unexpected exit)
	// that a person already acknowledged.
	AttentionAcked bool             `json:"attentionAcked"`
	CreatedAt      time.Time        `json:"createdAt"`
	UpdatedAt      time.Time        `json:"updatedAt"`
	Activity       activity.Summary `json:"activity"`
}

// CreateRequest describes one session attached to an existing worktree or Bot
// workspace. Exactly one of WorktreeID and BotID must be set.
type CreateRequest struct {
	WorktreeID string
	BotID      string
	// GroupID marks a Bot group room seat session. Empty for a normal Bot chat.
	GroupID string
	// GroupRoomName is the room display name for seat instructions. Optional;
	// when empty the room name is derived from Title.
	GroupRoomName string
	BotHome       bool
	Title         string
	Kind          Kind
	Harness       string
	// ProviderID is optional; empty uses the machine's own CLI configuration.
	ProviderID     string
	ApprovalMode   string
	PermissionMode ChatPermissionMode
	// Model overrides the provider's default model for chat sessions.
	Model string
	// Cwd is an optional worktree-relative starting directory. It is supported
	// for shell terminal sessions; empty means the worktree root.
	Cwd  string
	Cols uint16
	Rows uint16
	// ResumeToken resumes an existing provider conversation instead of creating
	// a new one. It is host-internal and never accepted from API clients.
	ResumeToken string
}

// LaunchResult is returned by Create, Resume, and Restart.
type LaunchResult struct {
	Session  Snapshot
	Warnings []string
}

// RemoveResult reports a removed session. The worktree is retained.
type RemoveResult struct {
	SessionID string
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

// Options configures the session service. Store and Worktrees are required;
// the host opens both and closes Store after session.Close.
type Options struct {
	// DataDir is the app-owned session data directory. It must be absolute.
	DataDir string
	// Store is the host database.
	Store *hostdata.Store
	// Worktrees resolves a worktree ID to its checkout.
	Worktrees WorktreeResolver
	// Bots resolves Bot workspace targets for Bot chat sessions.
	Bots BotWorkspaceResolver
	// Groups resolves group room seat workspaces and instructions.
	Groups GroupWorkspaceResolver
	// BotEnv returns extra environment variables for a Bot chat launch (the
	// CLI command, API URL/CA, bot-scoped token, and identity). Nil skips
	// injection. Errors are logged and the chat still launches without them.
	BotEnv func(ctx context.Context, botID, sessionID string) (map[string]string, error)
	// BotWorkGuide is appended to a Bot's instructions when BotEnv injects the
	// repository worker CLI.
	BotWorkGuide string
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
	// Chat is the bridge runtime. Nil disables chat sessions.
	Chat ChatRuntime
	// TerminalOwner optionally delegates terminal process ownership to an
	// icode-sessiond slot. Nil keeps the in-process ptyx manager (unit tests
	// and legacy embedded hosts).
	TerminalOwner TerminalOwner
	// ExternalActivity disables the local activity ingress in hosts whose
	// session owner daemon owns activity hooks and state.
	ExternalActivity bool
	// OwnerActivity projects owner activity transitions into the host service.
	OwnerActivity <-chan OwnerActivityUpdate
	// Adoptions lists live sessions that already exist in owner slots and must
	// be adopted instead of recovered as crashed.
	Adoptions []Adoption
	// WorkspaceTrust seeds Claude/Codex folder trust. Nil disables seeding.
	WorkspaceTrust TrustPreparer

	Now   func() time.Time
	NewID func(prefix string) string
	Warnf func(format string, args ...any)
}
