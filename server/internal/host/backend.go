package host

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

// TerminalAttachment is the subset of session.Terminal the host agent uses.
type TerminalAttachment interface {
	Snapshot() []byte
	Truncated() bool
	DroppedBytes() int64
	Size() (uint16, uint16)
	Events() <-chan session.OutputEvent
	Done() <-chan struct{}
	ExitStatus() (code int, requested bool, ok bool)
	AcquireInput() error
	TakeoverInput() error
	ReleaseInput()
	Write([]byte) (int, error)
	Resize(cols, rows uint16) error
	Close() error
}

// HarnessInfo is one catalog entry with its current detection.
type HarnessInfo struct {
	Definition harness.Definition
	Detection  harness.Detection
}

// Backend is the host runtime interface used by RPC handlers. The production
// implementation wraps session and workspace services; tests can provide a fake.
type Backend interface {
	Repositories(ctx context.Context) ([]workspace.Repository, error)
	Repository(ctx context.Context, id string) (workspace.Repository, error)
	InspectPath(ctx context.Context, path string) (workspace.Inspection, error)
	PrepareRepository(ctx context.Context, req workspace.PreparationRequest) (workspace.Repository, error)
	RetryPreparation(ctx context.Context, repoID string, identity *workspace.IdentityInput) (workspace.Repository, error)
	PreparationStatus(ctx context.Context, repoID string) (workspace.Repository, error)
	SubscribePreparation(repoID string) (<-chan workspace.PreparationProgress, func(), error)
	CloneRepository(ctx context.Context, req workspace.CloneRequest, progress func(workspace.CloneProgress)) (workspace.CloneResult, error)
	PersistCredential(ctx context.Context, req workspace.PersistCredentialRequest) (string, error)
	SSHStatus(ctx context.Context, repoID, attemptID string) (workspace.SSHStatus, error)
	SSHGenerate(ctx context.Context, repoID, attemptID string, consent bool) (workspace.SSHGenerateResult, error)
	SSHTest(ctx context.Context, repoID, attemptID, url string) (workspace.SSHTestResult, error)
	SSHTrust(ctx context.Context, repoID, attemptID, host string, port int, fingerprints []string) (workspace.SSHTrustResult, error)
	AddRepository(ctx context.Context, req workspace.AddRepositoryRequest) (workspace.Repository, error)
	UpdateRepository(ctx context.Context, id, name string) (workspace.Repository, error)
	RemoveRepository(ctx context.Context, id string) error
	Branches(ctx context.Context, repoID string) ([]workspace.Branch, error)

	Worktrees(ctx context.Context, repoID string) ([]workspace.Worktree, error)
	Worktree(ctx context.Context, id string) (workspace.Worktree, error)
	AddWorktree(ctx context.Context, req workspace.AddWorktreeRequest) (workspace.Worktree, error)
	PreviewRemoval(ctx context.Context, id string) (workspace.RemovalPreview, error)
	RemoveWorktree(ctx context.Context, id string, deleteBranch bool) (workspace.RemoveWorktreeResult, error)
	Harnesses(ctx context.Context) ([]HarnessInfo, error)

	List(ctx context.Context, worktreeID string) ([]session.Snapshot, error)
	Get(ctx context.Context, id string) (session.Snapshot, error)
	Create(ctx context.Context, req session.CreateRequest) (session.LaunchResult, error)
	UpdateSession(ctx context.Context, id, title string) (session.Snapshot, error)
	ClearUnread(sessionID string) bool
	Stop(ctx context.Context, id string) (session.Snapshot, error)
	Resume(ctx context.Context, id string) (session.LaunchResult, error)
	Restart(ctx context.Context, id string) (session.LaunchResult, error)
	Remove(ctx context.Context, id string) (session.RemoveResult, error)
	Attach(ctx context.Context, id, clientID string) (TerminalAttachment, error)

	SubscribeSessions(buffer int) (*session.Subscription, error)
	SubscribeWorkspace(buffer int) (*workspace.Subscription, error)
}

type serviceBackend struct {
	service   *session.Service
	workspace *workspace.Service
	detector  session.HarnessDetector
}

func (b serviceBackend) Repositories(ctx context.Context) ([]workspace.Repository, error) {
	return b.workspace.ListRepositories(ctx)
}

func (b serviceBackend) Repository(ctx context.Context, id string) (workspace.Repository, error) {
	return b.workspace.GetRepository(ctx, id)
}

func (b serviceBackend) InspectPath(ctx context.Context, path string) (workspace.Inspection, error) {
	return b.workspace.InspectPath(ctx, path)
}

func (b serviceBackend) PrepareRepository(ctx context.Context, req workspace.PreparationRequest) (workspace.Repository, error) {
	return b.workspace.PrepareRepository(ctx, req)
}

func (b serviceBackend) RetryPreparation(ctx context.Context, repoID string, identity *workspace.IdentityInput) (workspace.Repository, error) {
	return b.workspace.RetryPreparation(ctx, repoID, identity)
}

func (b serviceBackend) PreparationStatus(ctx context.Context, repoID string) (workspace.Repository, error) {
	return b.workspace.PreparationStatus(ctx, repoID)
}

func (b serviceBackend) SubscribePreparation(repoID string) (<-chan workspace.PreparationProgress, func(), error) {
	return b.workspace.SubscribePreparation(repoID)
}

func (b serviceBackend) CloneRepository(ctx context.Context, req workspace.CloneRequest, progress func(workspace.CloneProgress)) (workspace.CloneResult, error) {
	return b.workspace.CloneRepository(ctx, req, progress)
}

func (b serviceBackend) PersistCredential(ctx context.Context, req workspace.PersistCredentialRequest) (string, error) {
	return b.workspace.PersistCredential(ctx, req)
}

func (b serviceBackend) SSHStatus(ctx context.Context, repoID, attemptID string) (workspace.SSHStatus, error) {
	return b.workspace.SSHStatus(ctx, repoID, attemptID)
}

func (b serviceBackend) SSHGenerate(ctx context.Context, repoID, attemptID string, consent bool) (workspace.SSHGenerateResult, error) {
	return b.workspace.SSHGenerate(ctx, repoID, attemptID, consent)
}

func (b serviceBackend) SSHTest(ctx context.Context, repoID, attemptID, url string) (workspace.SSHTestResult, error) {
	return b.workspace.SSHTest(ctx, repoID, attemptID, url)
}

func (b serviceBackend) SSHTrust(ctx context.Context, repoID, attemptID, host string, port int, fingerprints []string) (workspace.SSHTrustResult, error) {
	return b.workspace.SSHTrust(ctx, repoID, attemptID, host, port, fingerprints)
}

func (b serviceBackend) AddRepository(ctx context.Context, req workspace.AddRepositoryRequest) (workspace.Repository, error) {
	return b.workspace.AddRepository(ctx, req)
}

func (b serviceBackend) UpdateRepository(ctx context.Context, id, name string) (workspace.Repository, error) {
	return b.workspace.UpdateRepository(ctx, id, name)
}

func (b serviceBackend) RemoveRepository(ctx context.Context, id string) error {
	return b.workspace.RemoveRepository(ctx, id)
}

func (b serviceBackend) Branches(ctx context.Context, repoID string) ([]workspace.Branch, error) {
	return b.workspace.ListBranches(ctx, repoID)
}

func (b serviceBackend) Worktrees(ctx context.Context, repoID string) ([]workspace.Worktree, error) {
	return b.workspace.ListWorktrees(ctx, repoID)
}

func (b serviceBackend) Worktree(ctx context.Context, id string) (workspace.Worktree, error) {
	return b.workspace.GetWorktree(ctx, id)
}

func (b serviceBackend) AddWorktree(ctx context.Context, req workspace.AddWorktreeRequest) (workspace.Worktree, error) {
	return b.workspace.AddWorktree(ctx, req)
}

func (b serviceBackend) PreviewRemoval(ctx context.Context, id string) (workspace.RemovalPreview, error) {
	return b.workspace.PreviewRemoval(ctx, id)
}

func (b serviceBackend) RemoveWorktree(ctx context.Context, id string, deleteBranch bool) (workspace.RemoveWorktreeResult, error) {
	return b.workspace.RemoveWorktree(ctx, id, deleteBranch)
}

func (b serviceBackend) Harnesses(ctx context.Context) ([]HarnessInfo, error) {
	definitions := harness.Definitions()
	out := make([]HarnessInfo, 0, len(definitions))
	for _, def := range definitions {
		detection, err := b.detector.Detect(ctx, def)
		if err != nil {
			detection = harness.Detection{
				ID: def.ID, Status: harness.DetectionFailed,
				Reason: harness.ReasonSpawnError, Detail: err.Error(),
			}
		}
		detection.ID = def.ID
		out = append(out, HarnessInfo{Definition: def, Detection: detection})
	}
	return out, nil
}

func (b serviceBackend) List(ctx context.Context, worktreeID string) ([]session.Snapshot, error) {
	return b.service.List(ctx, worktreeID)
}

func (b serviceBackend) Get(ctx context.Context, id string) (session.Snapshot, error) {
	return b.service.Get(ctx, id)
}

func (b serviceBackend) Create(ctx context.Context, req session.CreateRequest) (session.LaunchResult, error) {
	return b.service.Create(ctx, req)
}

func (b serviceBackend) UpdateSession(ctx context.Context, id, title string) (session.Snapshot, error) {
	return b.service.Update(ctx, id, title)
}

func (b serviceBackend) ClearUnread(sessionID string) bool {
	return b.service.ClearUnread(sessionID)
}

func (b serviceBackend) Stop(ctx context.Context, id string) (session.Snapshot, error) {
	return b.service.Stop(ctx, id)
}

func (b serviceBackend) Resume(ctx context.Context, id string) (session.LaunchResult, error) {
	return b.service.Resume(ctx, id)
}

func (b serviceBackend) Restart(ctx context.Context, id string) (session.LaunchResult, error) {
	return b.service.Restart(ctx, id)
}

func (b serviceBackend) Remove(ctx context.Context, id string) (session.RemoveResult, error) {
	return b.service.Remove(ctx, id)
}

func (b serviceBackend) Attach(ctx context.Context, id, clientID string) (TerminalAttachment, error) {
	terminal, err := b.service.Attach(ctx, id, clientID)
	if err != nil {
		return nil, err
	}
	return terminal, nil
}

func (b serviceBackend) SubscribeSessions(buffer int) (*session.Subscription, error) {
	return b.service.Subscribe(buffer)
}

func (b serviceBackend) SubscribeWorkspace(buffer int) (*workspace.Subscription, error) {
	return b.workspace.Subscribe(buffer), nil
}
