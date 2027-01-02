package host

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/api"
	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

type fakeTerminal struct {
	mu     sync.Mutex
	done   chan struct{}
	events chan session.OutputEvent
	once   sync.Once
	writes bytes.Buffer
	cols   uint16
	rows   uint16
	lease  bool
}

func newFakeTerminal() *fakeTerminal {
	return &fakeTerminal{
		done: make(chan struct{}), events: make(chan session.OutputEvent, 16),
		cols: 80, rows: 24,
	}
}

func (t *fakeTerminal) Snapshot() []byte    { return []byte("hello from snapshot") }
func (t *fakeTerminal) Truncated() bool     { return false }
func (t *fakeTerminal) DroppedBytes() int64 { return 0 }
func (t *fakeTerminal) Size() (uint16, uint16) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.cols, t.rows
}
func (t *fakeTerminal) Events() <-chan session.OutputEvent { return t.events }
func (t *fakeTerminal) Done() <-chan struct{}              { return t.done }
func (t *fakeTerminal) ExitStatus() (int, bool, bool)      { return 0, false, false }
func (t *fakeTerminal) AcquireInput() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.lease {
		return fmt.Errorf("lease held")
	}
	t.lease = true
	return nil
}
func (t *fakeTerminal) TakeoverInput() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.lease = true
	return nil
}
func (t *fakeTerminal) ReleaseInput() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.lease = false
}
func (t *fakeTerminal) Write(data []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.writes.Write(data)
}
func (t *fakeTerminal) Resize(cols, rows uint16) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.cols, t.rows = cols, rows
	return nil
}
func (t *fakeTerminal) Close() error {
	t.once.Do(func() { close(t.done) })
	return nil
}
func (t *fakeTerminal) written() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.writes.String()
}

type fakeBackend struct {
	mu                   sync.Mutex
	snapshot             session.Snapshot
	terminal             *fakeTerminal
	terminalPromptResult session.TerminalPromptResult
	terminalPromptErr    error
	created              session.CreateRequest
	preview              workspace.ImagePreview
	previewErr           error
	fileRange            fsx.FileRange
	rangeErr             error
	chatHistory          session.ChatHistoryPage
	subagent             session.ChatSubagentHistoryPage
	stoppedTaskIDs       []string
	stopErr              error
	updateRepoFn         func(context.Context, string, workspace.UpdateRepositoryRequest) (workspace.Repository, error)
}

func (b *fakeBackend) Repositories(context.Context) ([]workspace.Repository, error) {
	return nil, nil
}
func (b *fakeBackend) Repository(context.Context, string) (workspace.Repository, error) {
	return workspace.Repository{}, workspace.ErrRepoNotFound
}
func (b *fakeBackend) InspectPath(context.Context, string) (workspace.Inspection, error) {
	return workspace.Inspection{}, workspace.ErrInvalidRequest
}
func (b *fakeBackend) PrepareRepository(context.Context, workspace.PreparationRequest) (workspace.Repository, error) {
	return workspace.Repository{}, workspace.ErrInvalidRequest
}
func (b *fakeBackend) RetryPreparation(context.Context, string, *workspace.IdentityInput) (workspace.Repository, error) {
	return workspace.Repository{}, workspace.ErrInvalidRequest
}
func (b *fakeBackend) PreparationStatus(context.Context, string) (workspace.Repository, error) {
	return workspace.Repository{}, workspace.ErrRepoNotFound
}
func (b *fakeBackend) SubscribePreparation(string) (<-chan workspace.PreparationProgress, func(), error) {
	return nil, nil, fmt.Errorf("not supported")
}
func (b *fakeBackend) CloneRepository(context.Context, workspace.CloneRequest, func(workspace.CloneProgress)) (workspace.CloneResult, error) {
	return workspace.CloneResult{}, workspace.ErrInvalidRequest
}
func (b *fakeBackend) PersistCredential(context.Context, workspace.PersistCredentialRequest) (string, error) {
	return "", workspace.ErrInvalidRequest
}
func (b *fakeBackend) SSHStatus(context.Context, string, string) (workspace.SSHStatus, error) {
	return workspace.SSHStatus{}, workspace.ErrSSHUnavailable
}
func (b *fakeBackend) SSHGenerate(context.Context, string, string, bool) (workspace.SSHGenerateResult, error) {
	return workspace.SSHGenerateResult{}, workspace.ErrSSHUnavailable
}
func (b *fakeBackend) SSHTest(context.Context, string, string, string) (workspace.SSHTestResult, error) {
	return workspace.SSHTestResult{}, workspace.ErrSSHUnavailable
}
func (b *fakeBackend) SSHTrust(context.Context, string, string, string, int, []string) (workspace.SSHTrustResult, error) {
	return workspace.SSHTrustResult{}, workspace.ErrSSHTrustFailed
}
func (b *fakeBackend) AddRepository(context.Context, workspace.AddRepositoryRequest) (workspace.Repository, error) {
	return workspace.Repository{}, workspace.ErrInvalidRequest
}
func (b *fakeBackend) UpdateRepository(ctx context.Context, id string, req workspace.UpdateRepositoryRequest) (workspace.Repository, error) {
	if b.updateRepoFn != nil {
		return b.updateRepoFn(ctx, id, req)
	}
	return workspace.Repository{}, workspace.ErrRepoNotFound
}
func (b *fakeBackend) RemoveRepository(context.Context, string) error {
	return workspace.ErrRepoNotFound
}
func (b *fakeBackend) Branches(context.Context, string, bool) ([]workspace.Branch, error) {
	return nil, nil
}
func (b *fakeBackend) Worktrees(context.Context, string) ([]workspace.Worktree, error) {
	return nil, nil
}
func (b *fakeBackend) Worktree(context.Context, string) (workspace.Worktree, error) {
	return workspace.Worktree{}, workspace.ErrWorktreeNotFound
}
func (b *fakeBackend) ListFiles(context.Context, string, string, fsx.ListOptions) (fsx.Listing, error) {
	return fsx.Listing{}, fsx.ErrNotFound
}
func (b *fakeBackend) ReadFile(context.Context, string, string) (fsx.Content, error) {
	return fsx.Content{}, fsx.ErrNotFound
}
func (b *fakeBackend) ReadFilePreview(context.Context, string, string) (workspace.ImagePreview, error) {
	return b.preview, b.previewErr
}
func (b *fakeBackend) ReadFileRange(context.Context, string, string, int64, int64) (fsx.FileRange, error) {
	return b.fileRange, b.rangeErr
}
func (b *fakeBackend) WriteFile(context.Context, string, string, []byte, fsx.WriteOptions) (fsx.WriteResult, error) {
	return fsx.WriteResult{}, fsx.ErrNotFound
}
func (b *fakeBackend) StatFile(context.Context, string, string) (fsx.Stat, error) {
	return fsx.Stat{}, fsx.ErrNotFound
}
func (b *fakeBackend) CreateFile(context.Context, string, string, fsx.Kind) (fsx.Stat, error) {
	return fsx.Stat{}, fsx.ErrNotFound
}
func (b *fakeBackend) BeginFileUpload(context.Context, string, string, string, int64) (fsx.UploadBegin, error) {
	return fsx.UploadBegin{}, fsx.ErrNotFound
}
func (b *fakeBackend) WriteFileUploadChunk(context.Context, string, string, int64, []byte) (int64, error) {
	return 0, fsx.ErrNotFound
}
func (b *fakeBackend) CompleteFileUpload(context.Context, string, string) (fsx.UploadResult, error) {
	return fsx.UploadResult{}, fsx.ErrNotFound
}
func (b *fakeBackend) AbortFileUpload(context.Context, string, string) error {
	return fsx.ErrNotFound
}
func (b *fakeBackend) RenameFile(context.Context, string, string, string) error {
	return fsx.ErrNotFound
}
func (b *fakeBackend) MoveFiles(context.Context, string, [][2]string) ([]workspace.FileOpResult, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) CopyFiles(context.Context, string, [][2]string) ([]workspace.FileOpResult, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) RemoveFiles(context.Context, string, []string, bool) ([]workspace.FileOpResult, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) CopyFilePaths(context.Context, string, []string, bool) ([]string, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) TrashFiles(context.Context, string, []string, bool) (workspace.TrashResult, error) {
	return workspace.TrashResult{}, fsx.ErrNotFound
}
func (b *fakeBackend) RestoreTrash(context.Context, string, string) ([]workspace.TrashItemResult, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) ListTrash(context.Context, string) ([]workspace.TrashOperation, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) GitStatus(context.Context, string, bool) (gitx.Status, error) {
	return gitx.Status{}, fsx.ErrNotFound
}
func (b *fakeBackend) GitCheckIgnore(context.Context, string, []string) ([]string, error) {
	return nil, fsx.ErrNotFound
}
func (b *fakeBackend) WatchFiles(context.Context, string, []string) (*workspace.FileWatch, error) {
	return nil, fsx.ErrWatchUnsupported
}
func (b *fakeBackend) SearchFiles(context.Context, string, fsx.SearchOptions) (fsx.SearchResult, error) {
	return fsx.SearchResult{}, fsx.ErrNotFound
}
func (b *fakeBackend) ReplaceFiles(context.Context, string, fsx.ReplaceOptions) (fsx.ReplaceResult, error) {
	return fsx.ReplaceResult{}, fsx.ErrNotFound
}
func (b *fakeBackend) GitDiff(context.Context, string, string, gitx.DiffScope) (gitx.Diff, error) {
	return gitx.Diff{}, gitx.ErrNotRepository
}
func (b *fakeBackend) GitFileAtRevision(context.Context, string, string, string) (gitx.FileContent, error) {
	return gitx.FileContent{}, gitx.ErrNotFound
}
func (b *fakeBackend) GitApplyPatch(context.Context, string, string, string, string) error {
	return gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitBlame(context.Context, string, string) (gitx.BlameResult, error) {
	return gitx.BlameResult{}, gitx.ErrNotFound
}
func (b *fakeBackend) GitLog(context.Context, string, gitx.LogOptions) (gitx.LogPage, error) {
	return gitx.LogPage{}, gitx.ErrNotRepository
}
func (b *fakeBackend) GitCommitDetail(context.Context, string, string, string) (gitx.CommitDetail, error) {
	return gitx.CommitDetail{}, gitx.ErrNotFound
}
func (b *fakeBackend) GitRevisionFileDiff(context.Context, string, gitx.RevisionDiffInput) (gitx.Diff, error) {
	return gitx.Diff{}, gitx.ErrNotFound
}
func (b *fakeBackend) GitSetPathsStaged(context.Context, string, []gitx.PathTarget, bool) (gitx.BatchResult, error) {
	return gitx.BatchResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitDiscardPaths(context.Context, string, []gitx.PathTarget, string) (gitx.BatchResult, error) {
	return gitx.BatchResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitResolveConflict(context.Context, string, string) error {
	return gitx.ErrNotFound
}
func (b *fakeBackend) GitCommit(context.Context, string, string, gitx.CommitOptions) (gitx.CommitResult, error) {
	return gitx.CommitResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitAmend(context.Context, string, string, gitx.AmendOptions) (gitx.CommitResult, error) {
	return gitx.CommitResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitRemotes(context.Context, string) ([]gitx.Remote, error) {
	return nil, gitx.ErrNotRepository
}
func (b *fakeBackend) GitFetch(context.Context, string, string) error {
	return gitx.ErrNoRemote
}
func (b *fakeBackend) GitPull(context.Context, string, bool) (gitx.UpstreamResult, error) {
	return gitx.UpstreamResult{}, gitx.ErrNoUpstream
}
func (b *fakeBackend) GitPush(context.Context, string) (gitx.UpstreamResult, error) {
	return gitx.UpstreamResult{}, gitx.ErrNoUpstream
}
func (b *fakeBackend) GitPublish(context.Context, string) (gitx.UpstreamResult, error) {
	return gitx.UpstreamResult{}, gitx.ErrNoRemote
}
func (b *fakeBackend) GitPushTo(context.Context, string, gitx.PushToInput) (gitx.UpstreamResult, error) {
	return gitx.UpstreamResult{}, gitx.ErrNoRemote
}
func (b *fakeBackend) GitMerge(context.Context, string, string) (gitx.IntegrationResult, error) {
	return gitx.IntegrationResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitCherryPick(context.Context, string, string) (gitx.IntegrationResult, error) {
	return gitx.IntegrationResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitRevert(context.Context, string, string) (gitx.IntegrationResult, error) {
	return gitx.IntegrationResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitReset(context.Context, string, string, string) (gitx.ResetResult, error) {
	return gitx.ResetResult{}, gitx.ErrInvalidArgument
}
func (b *fakeBackend) GitOperationState(context.Context, string) (gitx.OperationKind, error) {
	return gitx.OperationNone, gitx.ErrNotRepository
}
func (b *fakeBackend) GitContinueOperation(context.Context, string) (gitx.IntegrationResult, error) {
	return gitx.IntegrationResult{}, gitx.ErrNoOperation
}
func (b *fakeBackend) GitAbortOperation(context.Context, string) (gitx.OperationKind, error) {
	return gitx.OperationNone, gitx.ErrNoOperation
}
func (b *fakeBackend) AddWorktree(context.Context, workspace.AddWorktreeRequest) (workspace.Worktree, error) {
	return workspace.Worktree{}, workspace.ErrInvalidRequest
}
func (b *fakeBackend) PreviewRemoval(context.Context, string) (workspace.RemovalPreview, error) {
	return workspace.RemovalPreview{}, workspace.ErrWorktreeNotFound
}
func (b *fakeBackend) RemoveWorktree(context.Context, string, RemoveWorktreeOptions) (workspace.RemoveWorktreeResult, error) {
	return workspace.RemoveWorktreeResult{}, workspace.ErrWorktreeNotFound
}
func (b *fakeBackend) Harnesses(context.Context) ([]HarnessInfo, error) {
	return nil, nil
}

func (b *fakeBackend) List(context.Context, string) ([]session.Snapshot, error) {
	return []session.Snapshot{b.snapshot}, nil
}
func (b *fakeBackend) Get(context.Context, string) (session.Snapshot, error) {
	return b.snapshot, nil
}
func (b *fakeBackend) Create(_ context.Context, req session.CreateRequest) (session.LaunchResult, error) {
	b.mu.Lock()
	b.created = req
	b.mu.Unlock()
	return session.LaunchResult{Session: b.snapshot}, nil
}
func (b *fakeBackend) UpdateSession(_ context.Context, _ string, title string) (session.Snapshot, error) {
	snapshot := b.snapshot
	snapshot.Title = title
	return snapshot, nil
}
func (b *fakeBackend) UpdateChatPermissionMode(_ context.Context, _ string, mode session.ChatPermissionMode) (session.ChatPermissionMode, error) {
	return mode, nil
}
func (b *fakeBackend) PromptChat(context.Context, string, string) (string, error) {
	return "trn_fixture", nil
}
func (b *fakeBackend) PromptChatWithAttachments(context.Context, string, string, []string) (string, error) {
	return "trn_fixture", nil
}
func (b *fakeBackend) SendChatPrompt(_ context.Context, _ string, _ string, _ []string, queueIfActive bool) (session.PromptOutcome, error) {
	if queueIfActive {
		return session.PromptOutcome{QueueID: "que_fixture", Queued: true}, nil
	}
	return session.PromptOutcome{TurnID: "trn_fixture"}, nil
}
func (b *fakeBackend) SendTerminalPrompt(_ context.Context, _ string, _ string, _ bool) (session.TerminalPromptResult, error) {
	if b.terminalPromptErr != nil {
		return session.TerminalPromptResult{}, b.terminalPromptErr
	}
	if b.terminalPromptResult.Status != "" {
		return b.terminalPromptResult, nil
	}
	return session.TerminalPromptResult{Status: "sent", Pasted: true, Submitted: true}, nil
}
func (b *fakeBackend) QueueChat(context.Context, string, string, string) (string, error) {
	return "que_fixture", nil
}
func (b *fakeBackend) QueueChatWithAttachments(context.Context, string, string, string, []string) (string, error) {
	return "que_fixture", nil
}
func (b *fakeBackend) ChatAttachments(context.Context, string) ([]session.ChatAttachment, error) {
	return []session.ChatAttachment{{AttachmentID: "att_fixture", Name: "shot.png", Mime: "image/png", Size: 3}}, nil
}
func (b *fakeBackend) UploadChatAttachment(context.Context, string, string, string, []byte) (session.ChatAttachment, error) {
	return session.ChatAttachment{AttachmentID: "att_fixture", Name: "shot.png", Mime: "image/png", Size: 3}, nil
}
func (b *fakeBackend) ReadChatAttachment(context.Context, string, string) (session.ChatAttachment, []byte, error) {
	return session.ChatAttachment{AttachmentID: "att_fixture", Name: "shot.png", Mime: "image/png", Size: 3}, []byte("png"), nil
}
func (b *fakeBackend) StageChatFile(context.Context, string, string, []byte) (session.StagedFile, error) {
	return session.StagedFile{Path: ".icode/drops/notes.txt", Name: "notes.txt", Size: 4}, nil
}
func (b *fakeBackend) FileIndex(context.Context, string, workspace.FileIndexRequest) (workspace.FileIndex, error) {
	return workspace.FileIndex{Paths: []string{"README.md", "src/main.ts"}, BuiltAt: 1}, nil
}
func (b *fakeBackend) DeleteChatAttachment(context.Context, string, string) error { return nil }
func (b *fakeBackend) QueuedChat(context.Context, string) ([]session.ChatQueueItem, error) {
	return []session.ChatQueueItem{{QueueID: "que_fixture", Position: 1, Text: "queued"}}, nil
}
func (b *fakeBackend) ChatQueueState(context.Context, string) (session.ChatQueueState, error) {
	items, _ := b.QueuedChat(context.Background(), "")
	return session.ChatQueueState{Items: items}, nil
}
func (b *fakeBackend) UpdateQueuedChat(context.Context, string, string, string) error { return nil }
func (b *fakeBackend) DeleteQueuedChat(context.Context, string, string) error         { return nil }
func (b *fakeBackend) SendQueuedChat(context.Context, string, string) (string, error) {
	return "trn_fixture", nil
}
func (b *fakeBackend) ResumeQueuedChat(context.Context, string) (bool, error) { return true, nil }
func (b *fakeBackend) SteerChat(context.Context, string, string) error        { return nil }
func (b *fakeBackend) SteerQueuedChat(context.Context, string, string) error  { return nil }
func (b *fakeBackend) CancelChatTurn(context.Context, string, string) error   { return nil }
func (b *fakeBackend) RespondChatPermission(context.Context, string, string, string) error {
	return nil
}
func (b *fakeBackend) RespondChatQuestion(context.Context, string, string, []string) error {
	return nil
}
func (b *fakeBackend) ChatHistory(context.Context, string, int64, int) (session.ChatHistoryPage, error) {
	return b.chatHistory, nil
}

func (b *fakeBackend) ChatSubagentHistory(context.Context, string, string, int64, int) (session.ChatSubagentHistoryPage, error) {
	return b.subagent, nil
}

func (b *fakeBackend) StopBackgroundTask(_ context.Context, _ string, taskID string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.stopErr != nil {
		return b.stopErr
	}
	b.stoppedTaskIDs = append(b.stoppedTaskIDs, taskID)
	return nil
}
func (b *fakeBackend) ChatCommands(context.Context, string) ([]session.ChatCommand, error) {
	return []session.ChatCommand{{
		Name:         "fixture-command",
		Description:  "Fixture command",
		Kind:         "command",
		ArgumentHint: "<target>",
		Aliases:      []string{"fixture"},
		Builtin:      true,
		Path:         "/fixture/SKILL.md",
		Scope:        "repo",
	}}, nil
}
func (b *fakeBackend) HandoffChatToTerminal(_ context.Context, _ string) (session.LaunchResult, error) {
	return session.LaunchResult{Session: b.snapshot}, nil
}
func (b *fakeBackend) ChatAdapters() []session.ChatAdapterInfo { return nil }
func (b *fakeBackend) ClearUnread(string) bool                 { return true }
func (b *fakeBackend) Stop(context.Context, string) (session.Snapshot, error) {
	snapshot := b.snapshot
	snapshot.State = session.StateExited
	return snapshot, nil
}
func (b *fakeBackend) Acknowledge(context.Context, string) (session.Snapshot, error) {
	snapshot := b.snapshot
	snapshot.AttentionAcked = true
	return snapshot, nil
}
func (b *fakeBackend) Resume(context.Context, string) (session.LaunchResult, error) {
	return session.LaunchResult{Session: b.snapshot}, nil
}
func (b *fakeBackend) Restart(context.Context, string) (session.LaunchResult, error) {
	return session.LaunchResult{Session: b.snapshot}, nil
}
func (b *fakeBackend) Remove(context.Context, string) (session.RemoveResult, error) {
	return session.RemoveResult{SessionID: b.snapshot.ID}, nil
}
func (b *fakeBackend) Attach(context.Context, string, string) (TerminalAttachment, error) {
	return b.terminal, nil
}
func (b *fakeBackend) SubscribeSessions(int) (*session.Subscription, error) {
	return nil, fmt.Errorf("not supported")
}
func (b *fakeBackend) SubscribeWorkspace(int) (*workspace.Subscription, error) {
	return nil, fmt.Errorf("not supported")
}

func TestAgentTLSEnrollment(t *testing.T) {
	app, err := api.New(api.Options{
		DataDir: t.TempDir(), MasterKey: bytes.Repeat([]byte{4}, 32), AdminToken: "admin_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	server := httptest.NewTLSServer(app.Handler())
	defer server.Close()
	caPath := writeServerCA(t, server)

	status, body := adminPostWithClient(t, server, server.Client(), "/v1/enrollment-tokens", nil)
	if status != http.StatusOK {
		t.Fatalf("enrollment token: %d %s", status, body)
	}
	var tokenResponse struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &tokenResponse); err != nil {
		t.Fatal(err)
	}
	hostDir := t.TempDir()
	identity, err := Enroll(context.Background(), EnrollOptions{
		APIURL: server.URL, Token: tokenResponse.Token, Name: "tls-host",
		DataDir: hostDir, Version: "test", CAFile: caPath, Client: server.Client(),
	})
	if err != nil {
		t.Fatalf("enroll: %v", err)
	}
	backend := &fakeBackend{snapshot: session.Snapshot{ID: "ses_tls", State: session.StateLive}}
	agent, err := New(Options{
		DataDir: hostDir, Identity: identity, Backend: backend,
		Version: "test", CAFile: caPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer agent.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runErr := make(chan error, 1)
	go func() { runErr <- agent.Run(ctx) }()
	waitOnlineClient(t, server, server.Client(), identity.HostID)
	cancel()
	select {
	case <-runErr:
	case <-time.After(3 * time.Second):
		t.Fatal("agent did not stop")
	}
}

func writeServerCA(t *testing.T, server *httptest.Server) string {
	t.Helper()
	cert := server.Certificate()
	if cert == nil {
		t.Fatal("test server has no certificate")
	}
	path := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{
		Type: "CERTIFICATE", Bytes: cert.Raw,
	}), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestFilePreviewHandler(t *testing.T) {
	data := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00}
	agent := &Agent{backend: &fakeBackend{preview: workspace.ImagePreview{
		Path: "image.png", Data: data, Size: int64(len(data)), ETag: "sha256:test",
	}}}
	params, err := json.Marshal(protocol.FilePreviewParams{WorktreeID: "wt_1", Path: "image.png"})
	if err != nil {
		t.Fatal(err)
	}
	result, err := agent.handleRequest(context.Background(), protocol.MethodFilePreview, params)
	if err != nil {
		t.Fatalf("handleRequest: %v", err)
	}
	preview, ok := result.(protocol.FilePreviewResult)
	if !ok {
		t.Fatalf("result type = %T", result)
	}
	decoded, err := protocol.DecodeBase64(preview.DataB64, int(imagex.MaxPreviewBytes))
	if err != nil || string(decoded) != string(data) || preview.ETag != "sha256:test" {
		t.Fatalf("preview = %+v, decoded = %d bytes, err = %v", preview, len(decoded), err)
	}

	agent = &Agent{backend: &fakeBackend{previewErr: workspace.ErrUnsupportedImage}}
	_, err = agent.handleRequest(context.Background(), protocol.MethodFilePreview, params)
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) || rpc.Data.Code != protocol.ErrUnsupportedMedia {
		t.Fatalf("unsupported error = %v", err)
	}

	agent = &Agent{backend: &fakeBackend{preview: workspace.ImagePreview{
		Path: "large.png", Data: make([]byte, imagex.MaxPreviewBytes+1),
	}}}
	_, err = agent.handleRequest(context.Background(), protocol.MethodFilePreview, params)
	if !errors.As(err, &rpc) || rpc.Data.Code != protocol.ErrFileTooLarge {
		t.Fatalf("oversized error = %v", err)
	}
}

func TestFileRangeHandler(t *testing.T) {
	data := []byte("%PDF-1.7")
	agent := &Agent{backend: &fakeBackend{fileRange: fsx.FileRange{
		Path: "doc.pdf", Offset: 1024, Data: data, Size: 4096, ETag: "sha256:test",
	}}}
	params, err := json.Marshal(protocol.FileRangeParams{
		WorktreeID: "wt_1", Path: "doc.pdf", Offset: 1024, Length: 64,
	})
	if err != nil {
		t.Fatal(err)
	}
	result, err := agent.handleRequest(context.Background(), protocol.MethodFileRange, params)
	if err != nil {
		t.Fatalf("handleRequest: %v", err)
	}
	fileRange, ok := result.(protocol.FileRangeResult)
	if !ok {
		t.Fatalf("result type = %T", result)
	}
	decoded, err := protocol.DecodeBase64(fileRange.DataB64, int(protocol.MaxFileRangeBytes))
	if err != nil || string(decoded) != string(data) || fileRange.Offset != 1024 ||
		fileRange.Length != int64(len(data)) || fileRange.Size != 4096 ||
		fileRange.ETag != "sha256:test" || fileRange.EOF {
		t.Fatalf("fileRange = %+v, decoded = %d bytes, err = %v", fileRange, len(decoded), err)
	}

	invalid := []protocol.FileRangeParams{
		{WorktreeID: "wt_1", Path: "doc.pdf", Offset: -1, Length: 10},
		{WorktreeID: "wt_1", Path: "doc.pdf", Offset: 0, Length: 0},
		{WorktreeID: "wt_1", Path: "doc.pdf", Offset: 0, Length: protocol.MaxFileRangeBytes + 1},
		{Path: "doc.pdf", Offset: 0, Length: 10},
	}
	for _, request := range invalid {
		raw, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		_, err = agent.handleRequest(context.Background(), protocol.MethodFileRange, raw)
		var rpc *protocol.RPCError
		if !errors.As(err, &rpc) || rpc.Code != protocol.CodeInvalidParams {
			t.Fatalf("request %+v error = %v", request, err)
		}
	}

	agent = &Agent{backend: &fakeBackend{fileRange: fsx.FileRange{
		Path: "large.pdf", Data: make([]byte, protocol.MaxFileRangeBytes+1),
	}}}
	_, err = agent.handleRequest(context.Background(), protocol.MethodFileRange, params)
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) || rpc.Data == nil || rpc.Data.Code != protocol.ErrFileTooLarge {
		t.Fatalf("oversized error = %v", err)
	}

	agent = &Agent{backend: &fakeBackend{rangeErr: fsx.ErrInvalidArgument}}
	_, err = agent.handleRequest(context.Background(), protocol.MethodFileRange, params)
	if !errors.As(err, &rpc) || rpc.Data == nil || rpc.Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("backend error = %v", err)
	}
}

func TestAgentTerminalEndToEnd(t *testing.T) {
	apiDir := t.TempDir()
	app, err := api.New(api.Options{
		DataDir: apiDir, MasterKey: bytes.Repeat([]byte{9}, 32), AdminToken: "admin_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	server := httptest.NewServer(app.Handler())
	defer server.Close()

	// Provider.
	status, body := adminPost(t, server, "/v1/providers", map[string]string{
		"harness": "claude", "name": "test", "baseUrl": "https://example.invalid",
		"model": "mock", "apiKey": "sk-test",
	})
	if status != http.StatusOK {
		t.Fatalf("provider: %d %s", status, body)
	}
	var providerResponse struct {
		Provider struct {
			ID string `json:"id"`
		} `json:"provider"`
	}
	if err := json.Unmarshal(body, &providerResponse); err != nil {
		t.Fatal(err)
	}
	// Enrollment token.
	status, body = adminPost(t, server, "/v1/enrollment-tokens", nil)
	if status != http.StatusOK {
		t.Fatalf("enrollment token: %d %s", status, body)
	}
	var tokenResponse struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &tokenResponse); err != nil {
		t.Fatal(err)
	}
	hostDir := t.TempDir()
	identity, err := Enroll(context.Background(), EnrollOptions{
		APIURL: server.URL, Token: tokenResponse.Token, Name: "host-test",
		DataDir: hostDir, Version: "test", Insecure: true,
	})
	if err != nil {
		t.Fatalf("enroll: %v", err)
	}
	now := time.Now()
	snapshot := session.Snapshot{
		ID: "ses_test", WorktreeID: "wt_test", Title: "test",
		ProviderID: providerResponse.Provider.ID, Harness: "claude",
		State: session.StateLive, IncarnationID: "inc_test",
		CreatedAt: now, UpdatedAt: now,
	}
	terminal := newFakeTerminal()
	backend := &fakeBackend{snapshot: snapshot, terminal: terminal}
	agent, err := New(Options{
		DataDir: hostDir, Identity: identity, Backend: backend,
		Version: "test", Insecure: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer agent.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runErr := make(chan error, 1)
	go func() { runErr <- agent.Run(ctx) }()
	waitOnline(t, server, identity.HostID)

	status, body = adminPost(t, server, "/v1/hosts/"+identity.HostID+"/worktrees/wt_test/sessions", map[string]any{
		"harness": "claude", "providerId": providerResponse.Provider.ID,
		"approvalMode": "unattended",
	})
	if status != http.StatusOK {
		t.Fatalf("create session: %d %s", status, body)
	}
	if backend.created.ApprovalMode != "unattended" {
		t.Fatalf("backend approval mode = %q", backend.created.ApprovalMode)
	}
	var createdResponse struct {
		Session protocol.SessionSnapshot `json:"session"`
	}
	if err := json.Unmarshal(body, &createdResponse); err != nil {
		t.Fatal(err)
	}
	if createdResponse.Session.ID != "ses_test" {
		t.Fatalf("session = %+v", createdResponse.Session)
	}

	status, body = adminPost(t, server, "/v1/ws-tickets", map[string]string{
		"purpose": "terminal", "hostId": identity.HostID, "sessionId": "ses_test",
	})
	if status != http.StatusOK {
		t.Fatalf("ticket: %d %s", status, body)
	}
	var ticketResponse struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(body, &ticketResponse); err != nil {
		t.Fatal(err)
	}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") +
		"/v1/hosts/" + identity.HostID + "/sessions/ses_test/terminal?ticket=" + ticketResponse.Ticket + "&cols=80&rows=24"
	ws, _, err := websocket.Dial(context.Background(), wsURL, nil)
	if err != nil {
		t.Fatalf("terminal dial: %v", err)
	}
	defer ws.CloseNow()
	readCtx, readCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer readCancel()
	frames := readFrames(t, readCtx, ws)
	expectFrame(t, frames, "attached")
	expectFrame(t, frames, "snapshot")
	expectFrame(t, frames, "snapshotDone")

	writeWS(t, ws, map[string]any{"type": "lease", "action": "acquire"})
	frame := nextFrame(t, frames)
	if frame["type"] != "lease" || frame["acquired"] != true {
		t.Fatalf("lease frame = %v", frame)
	}
	writeWS(t, ws, map[string]any{"type": "input", "dataB64": "aGk="})
	deadline := time.Now().Add(2 * time.Second)
	for terminal.written() != "hi" {
		if time.Now().After(deadline) {
			t.Fatalf("input not delivered: %q", terminal.written())
		}
		time.Sleep(10 * time.Millisecond)
	}
	writeWS(t, ws, map[string]any{"type": "resize", "cols": 100, "rows": 40})
	deadline = time.Now().Add(2 * time.Second)
	for {
		cols, rows := terminal.Size()
		if cols == 100 && rows == 40 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("resize not delivered: %dx%d", cols, rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	select {
	case <-runErr:
	case <-time.After(3 * time.Second):
		t.Fatal("agent did not stop")
	}
}

func adminPost(t *testing.T, server *httptest.Server, path string, value any) (int, []byte) {
	t.Helper()
	return adminPostWithClient(t, server, http.DefaultClient, path, value)
}

func adminPostWithClient(t *testing.T, server *httptest.Server, client *http.Client, path string, value any) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if value != nil {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(http.MethodPost, server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

func waitOnline(t *testing.T, server *httptest.Server, hostID string) {
	t.Helper()
	waitOnlineClient(t, server, http.DefaultClient, hostID)
}

func waitOnlineClient(t *testing.T, server *httptest.Server, client *http.Client, hostID string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		req, _ := http.NewRequest(http.MethodGet, server.URL+"/v1/hosts", nil)
		req.Header.Set("Authorization", "Bearer admin_test")
		resp, err := client.Do(req)
		if err == nil {
			data, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if strings.Contains(string(data), hostID) && strings.Contains(string(data), `"online":true`) {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("host did not come online")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func readFrames(t *testing.T, ctx context.Context, ws *websocket.Conn) <-chan map[string]any {
	t.Helper()
	out := make(chan map[string]any, 32)
	go func() {
		defer close(out)
		for {
			_, data, err := ws.Read(ctx)
			if err != nil {
				return
			}
			var frame map[string]any
			if json.Unmarshal(data, &frame) != nil {
				return
			}
			select {
			case out <- frame:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func expectFrame(t *testing.T, frames <-chan map[string]any, kind string) {
	t.Helper()
	for {
		frame, ok := <-frames
		if !ok {
			t.Fatalf("stream closed before %q", kind)
		}
		if frame["type"] == kind {
			return
		}
	}
}

func nextFrame(t *testing.T, frames <-chan map[string]any) map[string]any {
	t.Helper()
	for {
		frame, ok := <-frames
		if !ok {
			t.Fatal("stream closed")
		}
		if frame["type"] != "snapshot" && frame["type"] != "data" {
			return frame
		}
	}
}

func writeWS(t *testing.T, ws *websocket.Conn, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := ws.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatal(err)
	}
}
