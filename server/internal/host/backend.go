package host

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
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
	Definition          harness.Definition
	Detection           harness.Detection
	Chat                bool
	ChatPermissionModes []string
	ChatSteer           bool
	ChatQuestions       bool
	ChatImages          bool
	ChatModels          bool
	ChatCommands        bool
	ChatInstructions    bool
}

// RemoveWorktreeOptions controls a managed worktree removal through the host
// backend.
type RemoveWorktreeOptions struct {
	DeleteBranch          bool
	RemoveSessions        bool
	RequireMergedAndClean bool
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
	UpdateRepository(ctx context.Context, id string, req workspace.UpdateRepositoryRequest) (workspace.Repository, error)
	RemoveRepository(ctx context.Context, id string) error
	Branches(ctx context.Context, repoID string, includeRemotes bool) ([]workspace.Branch, error)

	Worktrees(ctx context.Context, repoID string) ([]workspace.Worktree, error)
	Worktree(ctx context.Context, id string) (workspace.Worktree, error)
	ListFiles(ctx context.Context, worktreeID, dir string, opts fsx.ListOptions) (fsx.Listing, error)
	FileIndex(ctx context.Context, worktreeID string, req workspace.FileIndexRequest) (workspace.FileIndex, error)
	ReadFile(ctx context.Context, worktreeID, path string) (fsx.Content, error)
	ReadFilePreview(ctx context.Context, worktreeID, path string) (workspace.ImagePreview, error)
	ReadFileRange(ctx context.Context, worktreeID, path string, offset, length int64) (fsx.FileRange, error)
	WriteFile(ctx context.Context, worktreeID, path string, data []byte, opts fsx.WriteOptions) (fsx.WriteResult, error)
	StatFile(ctx context.Context, worktreeID, path string) (fsx.Stat, error)
	CreateFile(ctx context.Context, worktreeID, path string, kind fsx.Kind) (fsx.Stat, error)
	BeginFileUpload(ctx context.Context, worktreeID, dir, name string, size int64) (fsx.UploadBegin, error)
	WriteFileUploadChunk(ctx context.Context, worktreeID, uploadID string, offset int64, data []byte) (int64, error)
	CompleteFileUpload(ctx context.Context, worktreeID, uploadID string) (fsx.UploadResult, error)
	AbortFileUpload(ctx context.Context, worktreeID, uploadID string) error
	RenameFile(ctx context.Context, worktreeID, from, to string) error
	MoveFiles(ctx context.Context, worktreeID string, pairs [][2]string) ([]workspace.FileOpResult, error)
	CopyFiles(ctx context.Context, worktreeID string, pairs [][2]string) ([]workspace.FileOpResult, error)
	RemoveFiles(ctx context.Context, worktreeID string, paths []string, missingOK bool) ([]workspace.FileOpResult, error)
	CopyFilePaths(ctx context.Context, worktreeID string, paths []string, relative bool) ([]string, error)
	TrashFiles(ctx context.Context, worktreeID string, paths []string, allowPermanentFallback bool) (workspace.TrashResult, error)
	RestoreTrash(ctx context.Context, worktreeID, operationID string) ([]workspace.TrashItemResult, error)
	ListTrash(ctx context.Context, worktreeID string) ([]workspace.TrashOperation, error)
	GitStatus(ctx context.Context, worktreeID string, includeStats bool) (gitx.Status, error)
	GitCheckIgnore(ctx context.Context, worktreeID string, paths []string) ([]string, error)
	WatchFiles(ctx context.Context, worktreeID string, roots []string) (*workspace.FileWatch, error)
	SearchFiles(ctx context.Context, worktreeID string, opts fsx.SearchOptions) (fsx.SearchResult, error)
	ReplaceFiles(ctx context.Context, worktreeID string, opts fsx.ReplaceOptions) (fsx.ReplaceResult, error)
	GitDiff(ctx context.Context, worktreeID, path string, scope gitx.DiffScope) (gitx.Diff, error)
	GitFileAtRevision(ctx context.Context, worktreeID, rev, path string) (gitx.FileContent, error)
	GitApplyPatch(ctx context.Context, worktreeID, path, patch, mode string) error
	GitBlame(ctx context.Context, worktreeID, path string) (gitx.BlameResult, error)
	GitLog(ctx context.Context, worktreeID string, opts gitx.LogOptions) (gitx.LogPage, error)
	GitCommitDetail(ctx context.Context, worktreeID, oid, parent string) (gitx.CommitDetail, error)
	GitRevisionFileDiff(ctx context.Context, worktreeID string, in gitx.RevisionDiffInput) (gitx.Diff, error)
	GitSetPathsStaged(ctx context.Context, worktreeID string, targets []gitx.PathTarget, staged bool) (gitx.BatchResult, error)
	GitDiscardPaths(ctx context.Context, worktreeID string, targets []gitx.PathTarget, expectedRevision string) (gitx.BatchResult, error)
	GitResolveConflict(ctx context.Context, worktreeID, path string) error
	GitCommit(ctx context.Context, worktreeID, message string, opts gitx.CommitOptions) (gitx.CommitResult, error)
	GitAmend(ctx context.Context, worktreeID, message string, opts gitx.AmendOptions) (gitx.CommitResult, error)
	GitRemotes(ctx context.Context, worktreeID string) ([]gitx.Remote, error)
	GitFetch(ctx context.Context, worktreeID, remote string) error
	GitPull(ctx context.Context, worktreeID string, rebase bool) (gitx.UpstreamResult, error)
	GitPush(ctx context.Context, worktreeID string) (gitx.UpstreamResult, error)
	GitPublish(ctx context.Context, worktreeID string) (gitx.UpstreamResult, error)
	GitPushTo(ctx context.Context, worktreeID string, in gitx.PushToInput) (gitx.UpstreamResult, error)
	GitMerge(ctx context.Context, worktreeID, ref string) (gitx.IntegrationResult, error)
	GitCherryPick(ctx context.Context, worktreeID, oid string) (gitx.IntegrationResult, error)
	GitRevert(ctx context.Context, worktreeID, oid string) (gitx.IntegrationResult, error)
	GitReset(ctx context.Context, worktreeID, oid, mode string) (gitx.ResetResult, error)
	GitOperationState(ctx context.Context, worktreeID string) (gitx.OperationKind, error)
	GitContinueOperation(ctx context.Context, worktreeID string) (gitx.IntegrationResult, error)
	GitAbortOperation(ctx context.Context, worktreeID string) (gitx.OperationKind, error)
	AddWorktree(ctx context.Context, req workspace.AddWorktreeRequest) (workspace.Worktree, error)
	PreviewRemoval(ctx context.Context, id string) (workspace.RemovalPreview, error)
	RemoveWorktree(ctx context.Context, id string, opts RemoveWorktreeOptions) (workspace.RemoveWorktreeResult, error)
	Harnesses(ctx context.Context) ([]HarnessInfo, error)

	List(ctx context.Context, worktreeID string) ([]session.Snapshot, error)
	Get(ctx context.Context, id string) (session.Snapshot, error)
	Create(ctx context.Context, req session.CreateRequest) (session.LaunchResult, error)
	UpdateSession(ctx context.Context, id, title string) (session.Snapshot, error)
	UpdateChatPermissionMode(ctx context.Context, id string, mode session.ChatPermissionMode) (session.ChatPermissionMode, error)
	PromptChat(ctx context.Context, sessionID, text string) (string, error)
	PromptChatWithAttachments(ctx context.Context, sessionID, text string, attachments []string) (string, error)
	SendChatPrompt(ctx context.Context, sessionID, text string, attachments []string, queueIfActive bool) (session.PromptOutcome, error)
	SendTerminalPrompt(ctx context.Context, sessionID, text string, submit bool) (session.TerminalPromptResult, error)
	QueueChat(ctx context.Context, sessionID, text, author string) (string, error)
	QueueChatWithAttachments(ctx context.Context, sessionID, text, author string, attachments []string) (string, error)
	QueuedChat(ctx context.Context, sessionID string) ([]session.ChatQueueItem, error)
	ChatQueueState(ctx context.Context, sessionID string) (session.ChatQueueState, error)
	UpdateQueuedChat(ctx context.Context, sessionID, queueID, text string) error
	DeleteQueuedChat(ctx context.Context, sessionID, queueID string) error
	SendQueuedChat(ctx context.Context, sessionID, queueID string) (string, error)
	ResumeQueuedChat(ctx context.Context, sessionID string) (bool, error)
	SteerChat(ctx context.Context, sessionID, text string) error
	SteerQueuedChat(ctx context.Context, sessionID, queueID string) error
	CancelChatTurn(ctx context.Context, sessionID, turnID string) error
	RespondChatPermission(ctx context.Context, sessionID, requestID, decision string) error
	RespondChatQuestion(ctx context.Context, sessionID, requestID string, answers []string) error
	ChatHistory(ctx context.Context, sessionID string, before int64, limit int) (session.ChatHistoryPage, error)
	ChatSubagentHistory(ctx context.Context, sessionID, agentID string, before int64, limit int) (session.ChatSubagentHistoryPage, error)
	StopBackgroundTask(ctx context.Context, sessionID, taskID string) error
	ChatCommands(ctx context.Context, sessionID string) ([]session.ChatCommand, error)
	HandoffChatToTerminal(ctx context.Context, sessionID string) (session.LaunchResult, error)
	UploadChatAttachment(ctx context.Context, sessionID, name, mime string, data []byte) (session.ChatAttachment, error)
	StageChatFile(ctx context.Context, sessionID, name string, data []byte) (session.StagedFile, error)
	ChatAttachments(ctx context.Context, sessionID string) ([]session.ChatAttachment, error)
	ReadChatAttachment(ctx context.Context, sessionID, attachmentID string) (session.ChatAttachment, []byte, error)
	DeleteChatAttachment(ctx context.Context, sessionID, attachmentID string) error
	ChatAdapters() []session.ChatAdapterInfo
	ClearUnread(sessionID string) bool
	Stop(ctx context.Context, id string) (session.Snapshot, error)
	Acknowledge(ctx context.Context, id string) (session.Snapshot, error)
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

func (b serviceBackend) UpdateRepository(ctx context.Context, id string, req workspace.UpdateRepositoryRequest) (workspace.Repository, error) {
	return b.workspace.UpdateRepository(ctx, id, req)
}

func (b serviceBackend) RemoveRepository(ctx context.Context, id string) error {
	return b.workspace.RemoveRepository(ctx, id)
}

func (b serviceBackend) Branches(ctx context.Context, repoID string, includeRemotes bool) ([]workspace.Branch, error) {
	return b.workspace.ListBranches(ctx, repoID, includeRemotes)
}

func (b serviceBackend) Worktrees(ctx context.Context, repoID string) ([]workspace.Worktree, error) {
	return b.workspace.ListWorktrees(ctx, repoID)
}

func (b serviceBackend) Worktree(ctx context.Context, id string) (workspace.Worktree, error) {
	return b.workspace.GetWorktree(ctx, id)
}

func (b serviceBackend) ListFiles(ctx context.Context, worktreeID, dir string, opts fsx.ListOptions) (fsx.Listing, error) {
	return b.workspace.ListFiles(ctx, worktreeID, dir, opts)
}

func (b serviceBackend) FileIndex(ctx context.Context, worktreeID string, req workspace.FileIndexRequest) (workspace.FileIndex, error) {
	return b.workspace.FileIndex(ctx, worktreeID, req)
}

func (b serviceBackend) ReadFile(ctx context.Context, worktreeID, path string) (fsx.Content, error) {
	return b.workspace.ReadFile(ctx, worktreeID, path)
}

func (b serviceBackend) ReadFilePreview(ctx context.Context, worktreeID, path string) (workspace.ImagePreview, error) {
	return b.workspace.ReadFilePreview(ctx, worktreeID, path)
}

func (b serviceBackend) ReadFileRange(ctx context.Context, worktreeID, path string, offset, length int64) (fsx.FileRange, error) {
	return b.workspace.ReadFileRange(ctx, worktreeID, path, offset, length)
}

func (b serviceBackend) WriteFile(ctx context.Context, worktreeID, path string, data []byte, opts fsx.WriteOptions) (fsx.WriteResult, error) {
	return b.workspace.WriteFile(ctx, worktreeID, path, data, opts)
}

func (b serviceBackend) StatFile(ctx context.Context, worktreeID, path string) (fsx.Stat, error) {
	return b.workspace.StatFile(ctx, worktreeID, path)
}

func (b serviceBackend) CreateFile(ctx context.Context, worktreeID, path string, kind fsx.Kind) (fsx.Stat, error) {
	return b.workspace.CreateFile(ctx, worktreeID, path, kind)
}

func (b serviceBackend) BeginFileUpload(ctx context.Context, worktreeID, dir, name string, size int64) (fsx.UploadBegin, error) {
	return b.workspace.BeginFileUpload(ctx, worktreeID, dir, name, size)
}

func (b serviceBackend) WriteFileUploadChunk(ctx context.Context, worktreeID, uploadID string, offset int64, data []byte) (int64, error) {
	return b.workspace.WriteFileUploadChunk(ctx, worktreeID, uploadID, offset, data)
}

func (b serviceBackend) CompleteFileUpload(ctx context.Context, worktreeID, uploadID string) (fsx.UploadResult, error) {
	return b.workspace.CompleteFileUpload(ctx, worktreeID, uploadID)
}

func (b serviceBackend) AbortFileUpload(ctx context.Context, worktreeID, uploadID string) error {
	return b.workspace.AbortFileUpload(ctx, worktreeID, uploadID)
}

func (b serviceBackend) RenameFile(ctx context.Context, worktreeID, from, to string) error {
	return b.workspace.RenameFile(ctx, worktreeID, from, to)
}

func (b serviceBackend) MoveFiles(ctx context.Context, worktreeID string, pairs [][2]string) ([]workspace.FileOpResult, error) {
	return b.workspace.MoveFiles(ctx, worktreeID, pairs)
}

func (b serviceBackend) CopyFiles(ctx context.Context, worktreeID string, pairs [][2]string) ([]workspace.FileOpResult, error) {
	return b.workspace.CopyFiles(ctx, worktreeID, pairs)
}

func (b serviceBackend) RemoveFiles(ctx context.Context, worktreeID string, paths []string, missingOK bool) ([]workspace.FileOpResult, error) {
	return b.workspace.RemoveFiles(ctx, worktreeID, paths, missingOK)
}

func (b serviceBackend) CopyFilePaths(ctx context.Context, worktreeID string, paths []string, relative bool) ([]string, error) {
	return b.workspace.CopyFilePaths(ctx, worktreeID, paths, relative)
}

func (b serviceBackend) TrashFiles(ctx context.Context, worktreeID string, paths []string, allowPermanentFallback bool) (workspace.TrashResult, error) {
	return b.workspace.TrashFiles(ctx, worktreeID, paths, allowPermanentFallback)
}

func (b serviceBackend) RestoreTrash(ctx context.Context, worktreeID, operationID string) ([]workspace.TrashItemResult, error) {
	return b.workspace.RestoreTrash(ctx, worktreeID, operationID)
}

func (b serviceBackend) ListTrash(ctx context.Context, worktreeID string) ([]workspace.TrashOperation, error) {
	return b.workspace.ListTrash(ctx, worktreeID)
}

func (b serviceBackend) GitStatus(ctx context.Context, worktreeID string, includeStats bool) (gitx.Status, error) {
	return b.workspace.GitStatus(ctx, worktreeID, includeStats)
}

func (b serviceBackend) GitCheckIgnore(ctx context.Context, worktreeID string, paths []string) ([]string, error) {
	return b.workspace.GitCheckIgnore(ctx, worktreeID, paths)
}

func (b serviceBackend) WatchFiles(ctx context.Context, worktreeID string, roots []string) (*workspace.FileWatch, error) {
	return b.workspace.WatchFiles(ctx, worktreeID, roots)
}

func (b serviceBackend) SearchFiles(ctx context.Context, worktreeID string, opts fsx.SearchOptions) (fsx.SearchResult, error) {
	return b.workspace.SearchFiles(ctx, worktreeID, opts)
}

func (b serviceBackend) ReplaceFiles(ctx context.Context, worktreeID string, opts fsx.ReplaceOptions) (fsx.ReplaceResult, error) {
	return b.workspace.ReplaceFiles(ctx, worktreeID, opts)
}

func (b serviceBackend) GitDiff(ctx context.Context, worktreeID, path string, scope gitx.DiffScope) (gitx.Diff, error) {
	return b.workspace.GitDiff(ctx, worktreeID, path, scope)
}

func (b serviceBackend) GitFileAtRevision(ctx context.Context, worktreeID, rev, path string) (gitx.FileContent, error) {
	return b.workspace.GitFileAtRevision(ctx, worktreeID, rev, path)
}

func (b serviceBackend) GitApplyPatch(ctx context.Context, worktreeID, path, patch, mode string) error {
	return b.workspace.GitApplyPatch(ctx, worktreeID, path, patch, mode)
}

func (b serviceBackend) GitBlame(ctx context.Context, worktreeID, path string) (gitx.BlameResult, error) {
	return b.workspace.GitBlame(ctx, worktreeID, path)
}

func (b serviceBackend) GitLog(ctx context.Context, worktreeID string, opts gitx.LogOptions) (gitx.LogPage, error) {
	return b.workspace.GitLog(ctx, worktreeID, opts)
}

func (b serviceBackend) GitCommitDetail(ctx context.Context, worktreeID, oid, parent string) (gitx.CommitDetail, error) {
	return b.workspace.GitCommitDetail(ctx, worktreeID, oid, parent)
}

func (b serviceBackend) GitRevisionFileDiff(ctx context.Context, worktreeID string, in gitx.RevisionDiffInput) (gitx.Diff, error) {
	return b.workspace.GitRevisionFileDiff(ctx, worktreeID, in)
}

func (b serviceBackend) GitSetPathsStaged(ctx context.Context, worktreeID string, targets []gitx.PathTarget, staged bool) (gitx.BatchResult, error) {
	return b.workspace.GitSetPathsStaged(ctx, worktreeID, targets, staged)
}

func (b serviceBackend) GitDiscardPaths(ctx context.Context, worktreeID string, targets []gitx.PathTarget, expectedRevision string) (gitx.BatchResult, error) {
	return b.workspace.GitDiscardPaths(ctx, worktreeID, targets, expectedRevision)
}

func (b serviceBackend) GitResolveConflict(ctx context.Context, worktreeID, path string) error {
	return b.workspace.GitResolveConflict(ctx, worktreeID, path)
}

func (b serviceBackend) GitCommit(ctx context.Context, worktreeID, message string, opts gitx.CommitOptions) (gitx.CommitResult, error) {
	return b.workspace.GitCommit(ctx, worktreeID, message, opts)
}

func (b serviceBackend) GitAmend(ctx context.Context, worktreeID, message string, opts gitx.AmendOptions) (gitx.CommitResult, error) {
	return b.workspace.GitAmend(ctx, worktreeID, message, opts)
}

func (b serviceBackend) GitRemotes(ctx context.Context, worktreeID string) ([]gitx.Remote, error) {
	return b.workspace.GitRemotes(ctx, worktreeID)
}

func (b serviceBackend) GitFetch(ctx context.Context, worktreeID, remote string) error {
	return b.workspace.GitFetch(ctx, worktreeID, remote)
}

func (b serviceBackend) GitPull(ctx context.Context, worktreeID string, rebase bool) (gitx.UpstreamResult, error) {
	return b.workspace.GitPull(ctx, worktreeID, rebase)
}

func (b serviceBackend) GitPush(ctx context.Context, worktreeID string) (gitx.UpstreamResult, error) {
	return b.workspace.GitPush(ctx, worktreeID)
}

func (b serviceBackend) GitPublish(ctx context.Context, worktreeID string) (gitx.UpstreamResult, error) {
	return b.workspace.GitPublish(ctx, worktreeID)
}

func (b serviceBackend) GitPushTo(ctx context.Context, worktreeID string, in gitx.PushToInput) (gitx.UpstreamResult, error) {
	return b.workspace.GitPushTo(ctx, worktreeID, in)
}

func (b serviceBackend) GitMerge(ctx context.Context, worktreeID, ref string) (gitx.IntegrationResult, error) {
	return b.workspace.GitMerge(ctx, worktreeID, ref)
}

func (b serviceBackend) GitCherryPick(ctx context.Context, worktreeID, oid string) (gitx.IntegrationResult, error) {
	return b.workspace.GitCherryPick(ctx, worktreeID, oid)
}

func (b serviceBackend) GitRevert(ctx context.Context, worktreeID, oid string) (gitx.IntegrationResult, error) {
	return b.workspace.GitRevert(ctx, worktreeID, oid)
}

func (b serviceBackend) GitReset(ctx context.Context, worktreeID, oid, mode string) (gitx.ResetResult, error) {
	return b.workspace.GitReset(ctx, worktreeID, oid, mode)
}

func (b serviceBackend) GitOperationState(ctx context.Context, worktreeID string) (gitx.OperationKind, error) {
	return b.workspace.GitOperationState(ctx, worktreeID)
}

func (b serviceBackend) GitContinueOperation(ctx context.Context, worktreeID string) (gitx.IntegrationResult, error) {
	return b.workspace.GitContinueOperation(ctx, worktreeID)
}

func (b serviceBackend) GitAbortOperation(ctx context.Context, worktreeID string) (gitx.OperationKind, error) {
	return b.workspace.GitAbortOperation(ctx, worktreeID)
}

func (b serviceBackend) AddWorktree(ctx context.Context, req workspace.AddWorktreeRequest) (workspace.Worktree, error) {
	return b.workspace.AddWorktree(ctx, req)
}

func (b serviceBackend) PreviewRemoval(ctx context.Context, id string) (workspace.RemovalPreview, error) {
	return b.workspace.PreviewRemoval(ctx, id)
}

func (b serviceBackend) RemoveWorktree(ctx context.Context, id string, opts RemoveWorktreeOptions) (workspace.RemoveWorktreeResult, error) {
	wsOpts := workspace.RemoveWorktreeOptions{
		DeleteBranch:          opts.DeleteBranch,
		RequireMergedAndClean: opts.RequireMergedAndClean,
	}
	if !opts.RemoveSessions && !opts.RequireMergedAndClean {
		return b.workspace.RemoveWorktreeWithOptions(ctx, id, wsOpts)
	}
	sessions, err := b.service.List(ctx, id)
	if err != nil {
		return workspace.RemoveWorktreeResult{}, err
	}
	if opts.RequireMergedAndClean {
		// Unattended cleanup never stops or removes a live session; the caller
		// retries once the worktree is idle. Verify merged/clean before removing
		// any session so a refused cleanup leaves the worktree untouched.
		for _, snapshot := range sessions {
			if snapshot.State.Active() {
				return workspace.RemoveWorktreeResult{}, fmt.Errorf("%w: session %s is still active", workspace.ErrWorktreeInUse, snapshot.ID)
			}
		}
		if err := b.workspace.CheckMergedAndClean(ctx, id); err != nil {
			return workspace.RemoveWorktreeResult{}, err
		}
	}
	if opts.RemoveSessions {
		// A worktree is the unit the person picked, so live sessions are stopped
		// rather than blocking the removal. Sessions are deleted before the
		// checkout so the workspace layer no longer sees dependants.
		for _, snapshot := range sessions {
			if snapshot.State.Active() {
				if _, err := b.service.Stop(ctx, snapshot.ID); err != nil {
					return workspace.RemoveWorktreeResult{}, err
				}
			}
			if _, err := b.service.Remove(ctx, snapshot.ID); err != nil {
				return workspace.RemoveWorktreeResult{}, err
			}
		}
	}
	return b.workspace.RemoveWorktreeWithOptions(ctx, id, wsOpts)
}

func (b serviceBackend) Harnesses(ctx context.Context) ([]HarnessInfo, error) {
	definitions := harness.Definitions()
	chatAdapters := make(map[string]session.ChatAdapterInfo)
	for _, info := range b.service.ChatAdapters() {
		chatAdapters[info.Harness] = info
	}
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
		info := HarnessInfo{Definition: def, Detection: detection}
		if chat, ok := chatAdapters[def.ID]; ok {
			info.Chat = true
			info.ChatSteer = chat.Steer
			info.ChatQuestions = chat.Questions
			info.ChatImages = chat.Images
			info.ChatModels = chat.Models
			info.ChatCommands = chat.Commands
			info.ChatInstructions = chat.Instructions
			for _, mode := range chat.PermissionModes {
				info.ChatPermissionModes = append(info.ChatPermissionModes, string(mode))
			}
		}
		out = append(out, info)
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

func (b serviceBackend) UpdateChatPermissionMode(ctx context.Context, id string, mode session.ChatPermissionMode) (session.ChatPermissionMode, error) {
	return b.service.UpdateChatPermissionMode(ctx, id, mode)
}

func (b serviceBackend) PromptChat(ctx context.Context, sessionID, text string) (string, error) {
	return b.service.PromptChat(ctx, sessionID, text)
}

func (b serviceBackend) PromptChatWithAttachments(ctx context.Context, sessionID, text string, attachments []string) (string, error) {
	return b.service.PromptChatWithAttachments(ctx, sessionID, text, attachments)
}

func (b serviceBackend) PromptChatWithOrigin(ctx context.Context, sessionID, text, origin, originRef string) (string, error) {
	return b.service.PromptChatWithOrigin(ctx, sessionID, text, nil, origin, originRef)
}

func (b serviceBackend) SendChatPrompt(ctx context.Context, sessionID, text string, attachments []string, queueIfActive bool) (session.PromptOutcome, error) {
	return b.service.SendChatPrompt(ctx, sessionID, text, attachments, queueIfActive)
}

func (b serviceBackend) SendTerminalPrompt(ctx context.Context, sessionID, text string, submit bool) (session.TerminalPromptResult, error) {
	return b.service.SendTerminalPrompt(ctx, sessionID, text, submit)
}

func (b serviceBackend) QueueChat(ctx context.Context, sessionID, text, author string) (string, error) {
	return b.service.QueueChat(ctx, sessionID, text, author)
}

func (b serviceBackend) QueueChatWithAttachments(ctx context.Context, sessionID, text, author string, attachments []string) (string, error) {
	return b.service.QueueChatWithAttachments(ctx, sessionID, text, author, attachments)
}

func (b serviceBackend) QueuedChat(ctx context.Context, sessionID string) ([]session.ChatQueueItem, error) {
	return b.service.QueuedChat(ctx, sessionID)
}

func (b serviceBackend) ChatQueueState(ctx context.Context, sessionID string) (session.ChatQueueState, error) {
	return b.service.ChatQueueState(ctx, sessionID)
}

func (b serviceBackend) UpdateQueuedChat(ctx context.Context, sessionID, queueID, text string) error {
	return b.service.UpdateQueuedChat(ctx, sessionID, queueID, text)
}

func (b serviceBackend) DeleteQueuedChat(ctx context.Context, sessionID, queueID string) error {
	return b.service.DeleteQueuedChat(ctx, sessionID, queueID)
}

func (b serviceBackend) SendQueuedChat(ctx context.Context, sessionID, queueID string) (string, error) {
	return b.service.SendQueuedChat(ctx, sessionID, queueID)
}

func (b serviceBackend) ResumeQueuedChat(ctx context.Context, sessionID string) (bool, error) {
	return b.service.ResumeQueuedChat(ctx, sessionID)
}

func (b serviceBackend) SteerChat(ctx context.Context, sessionID, text string) error {
	return b.service.SteerChat(ctx, sessionID, text)
}

func (b serviceBackend) SteerQueuedChat(ctx context.Context, sessionID, queueID string) error {
	return b.service.SteerQueuedChat(ctx, sessionID, queueID)
}

func (b serviceBackend) CancelChatTurn(ctx context.Context, sessionID, turnID string) error {
	return b.service.CancelChatTurn(ctx, sessionID, turnID)
}

func (b serviceBackend) RespondChatPermission(ctx context.Context, sessionID, requestID, decision string) error {
	return b.service.RespondChatPermission(ctx, sessionID, requestID, decision)
}

func (b serviceBackend) RespondChatQuestion(ctx context.Context, sessionID, requestID string, answers []string) error {
	return b.service.RespondChatQuestion(ctx, sessionID, requestID, answers)
}

func (b serviceBackend) ChatHistory(ctx context.Context, sessionID string, before int64, limit int) (session.ChatHistoryPage, error) {
	return b.service.ChatHistory(ctx, sessionID, before, limit)
}

func (b serviceBackend) ChatSubagentHistory(ctx context.Context, sessionID, agentID string, before int64, limit int) (session.ChatSubagentHistoryPage, error) {
	return b.service.ChatSubagentHistory(ctx, sessionID, agentID, before, limit)
}

func (b serviceBackend) StopBackgroundTask(ctx context.Context, sessionID, taskID string) error {
	return b.service.StopBackgroundTask(ctx, sessionID, taskID)
}

func (b serviceBackend) ChatCommands(ctx context.Context, sessionID string) ([]session.ChatCommand, error) {
	return b.service.ChatCommands(ctx, sessionID)
}

func (b serviceBackend) HandoffChatToTerminal(ctx context.Context, sessionID string) (session.LaunchResult, error) {
	return b.service.HandoffChatToTerminal(ctx, sessionID)
}

func (b serviceBackend) UploadChatAttachment(ctx context.Context, sessionID, name, mime string, data []byte) (session.ChatAttachment, error) {
	return b.service.UploadChatAttachment(ctx, sessionID, name, mime, data)
}

func (b serviceBackend) StageChatFile(ctx context.Context, sessionID, name string, data []byte) (session.StagedFile, error) {
	return b.service.StageChatFile(ctx, sessionID, name, data)
}

func (b serviceBackend) ChatAttachments(ctx context.Context, sessionID string) ([]session.ChatAttachment, error) {
	return b.service.ChatAttachments(ctx, sessionID)
}

func (b serviceBackend) ReadChatAttachment(ctx context.Context, sessionID, attachmentID string) (session.ChatAttachment, []byte, error) {
	return b.service.ReadChatAttachment(ctx, sessionID, attachmentID)
}

func (b serviceBackend) DeleteChatAttachment(ctx context.Context, sessionID, attachmentID string) error {
	return b.service.DeleteChatAttachment(ctx, sessionID, attachmentID)
}

func (b serviceBackend) ChatAdapters() []session.ChatAdapterInfo {
	return b.service.ChatAdapters()
}

func (b serviceBackend) ClearUnread(sessionID string) bool {
	return b.service.ClearUnread(sessionID)
}

func (b serviceBackend) Stop(ctx context.Context, id string) (session.Snapshot, error) {
	return b.service.Stop(ctx, id)
}

func (b serviceBackend) Acknowledge(ctx context.Context, id string) (session.Snapshot, error) {
	return b.service.Acknowledge(ctx, id)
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

func (b serviceBackend) AppendChatActivity(ctx context.Context, sessionID, originRef string, payload json.RawMessage) error {
	return b.service.AppendChatActivity(ctx, sessionID, originRef, payload)
}

func (b serviceBackend) SubscribeSessions(buffer int) (*session.Subscription, error) {
	return b.service.Subscribe(buffer)
}

func (b serviceBackend) SubscribeWorkspace(buffer int) (*workspace.Subscription, error) {
	return b.workspace.Subscribe(buffer), nil
}
