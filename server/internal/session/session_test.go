package session

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/approval"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/harness/trust"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

var testNow = time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)

type fakeProcess struct {
	mu       sync.Mutex
	done     chan struct{}
	reader   *io.PipeReader
	writer   *io.PipeWriter
	status   ptyx.ExitStatus
	finished bool
	writes   bytes.Buffer
}

func newFakeProcess() *fakeProcess {
	reader, writer := io.Pipe()
	return &fakeProcess{done: make(chan struct{}), reader: reader, writer: writer}
}

func (p *fakeProcess) Read(buf []byte) (int, error) { return p.reader.Read(buf) }

func (p *fakeProcess) Write(buf []byte) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.writes.Write(buf)
}

func (p *fakeProcess) Resize(uint16, uint16) error { return nil }

func (p *fakeProcess) Close() error {
	p.mu.Lock()
	if p.finished {
		p.mu.Unlock()
		return nil
	}
	p.finished = true
	p.status = ptyx.ExitStatus{Code: 0, Requested: true}
	close(p.done)
	_ = p.writer.Close()
	p.mu.Unlock()
	return nil
}

func (p *fakeProcess) exit(code int) {
	p.mu.Lock()
	if p.finished {
		p.mu.Unlock()
		return
	}
	p.finished = true
	p.status = ptyx.ExitStatus{Code: code}
	close(p.done)
	_ = p.writer.Close()
	p.mu.Unlock()
}

func (p *fakeProcess) Done() <-chan struct{} { return p.done }

func (p *fakeProcess) ExitStatus() ptyx.ExitStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.status
}

func (p *fakeProcess) PID() int { return 4242 }

type fakeSpawner struct {
	mu      sync.Mutex
	configs []ptyx.Config
	procs   []*fakeProcess
}

func (s *fakeSpawner) Start(cfg ptyx.Config) (ptyx.Process, error) {
	proc := newFakeProcess()
	s.mu.Lock()
	s.configs = append(s.configs, cfg)
	s.procs = append(s.procs, proc)
	s.mu.Unlock()
	return proc, nil
}

func (s *fakeSpawner) last() (*fakeProcess, ptyx.Config) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.procs) == 0 {
		return nil, ptyx.Config{}
	}
	index := len(s.procs) - 1
	return s.procs[index], s.configs[index]
}

type fakeDetector struct {
	detection harness.Detection
}

func (d fakeDetector) Detect(context.Context, harness.Definition) (harness.Detection, error) {
	return d.detection, nil
}

func (fakeDetector) Environ() []string { return append([]string(nil), os.Environ()...) }

type fakeProviderFiles struct {
	spec provider.LaunchSpec
}

func (f fakeProviderFiles) Materialize(context.Context, provider.Config, *provider.Plan, string) (provider.Materialization, error) {
	return provider.Materialization{Spec: f.spec}, nil
}

type fakeResolver struct {
	cfg provider.Config
}

func (r fakeResolver) Resolve(context.Context, string) (provider.Config, error) {
	return r.cfg, nil
}

type fakeWorktreeResolver struct {
	target hostdata.WorktreeTarget
	err    error
}

func (r fakeWorktreeResolver) ResolveForSession(_ context.Context, worktreeID string) (hostdata.WorktreeTarget, error) {
	if r.err != nil {
		return hostdata.WorktreeTarget{}, r.err
	}
	target := r.target
	if target.ID == "" {
		target.ID = worktreeID
	}
	return target, nil
}

func (r fakeWorktreeResolver) ResolveSessionDirectory(_ context.Context, worktreeID, cwd string) (hostdata.WorktreeDirectory, error) {
	if r.err != nil {
		return hostdata.WorktreeDirectory{}, r.err
	}
	target := r.target
	if target.ID == "" {
		target.ID = worktreeID
	}
	if cwd == "" {
		return hostdata.WorktreeDirectory{WorktreeID: target.ID, Path: target.Path}, nil
	}
	absolute := filepath.Join(target.Path, filepath.FromSlash(cwd))
	info, err := os.Stat(absolute)
	if err != nil {
		return hostdata.WorktreeDirectory{}, err
	}
	if !info.IsDir() {
		return hostdata.WorktreeDirectory{}, errors.New("not a directory")
	}
	return hostdata.WorktreeDirectory{WorktreeID: target.ID, Relative: cwd, Path: absolute}, nil
}

type testEnv struct {
	service *Service
	store   *hostdata.Store
	target  hostdata.WorktreeTarget
	dataDir string
	dbPath  string
}

func newTestEnv(t *testing.T, spawner *fakeSpawner, cfg provider.Config, detection harness.Detection, providerSpec provider.LaunchSpec) *testEnv {
	t.Helper()
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "host.db")
	store, err := hostdata.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	targetPath := t.TempDir()
	repo := hostdata.Repository{
		ID: "repo_test", Path: targetPath, PathKey: hostdata.PathKey(targetPath),
		Name: "test", DefaultBranch: "main", CreatedAt: testNow, UpdatedAt: testNow,
	}
	primary := hostdata.Worktree{
		ID: "wt_test", RepoID: repo.ID, Kind: hostdata.WorktreeKindPrimary,
		Path: targetPath, PathKey: hostdata.PathKey(targetPath), Branch: "main",
		BaseRef: "main", BaseOID: "0123456789abcdef0123456789abcdef01234567",
		State: hostdata.WorktreeStateReady, CreatedAt: testNow, UpdatedAt: testNow,
	}
	if err := store.WithTx(context.Background(), func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(context.Background(), repo, primary)
	}); err != nil {
		t.Fatal(err)
	}
	target := hostdata.WorktreeTarget{ID: primary.ID, Path: targetPath}

	service, err := New(Options{
		DataDir:          dataDir,
		Store:            store,
		Worktrees:        fakeWorktreeResolver{target: target},
		ProviderResolver: fakeResolver{cfg: cfg},
		HarnessDetector:  fakeDetector{detection: detection},
		ProviderFiles:    fakeProviderFiles{spec: providerSpec},
		Now:              func() time.Time { return testNow },
	})
	if err != nil {
		t.Fatal(err)
	}
	service.pty = ptyx.NewManager(ptyx.ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	return &testEnv{service: service, store: store, target: target, dataDir: dataDir, dbPath: dbPath}
}

func newClaudeEnv(t *testing.T, spawner *fakeSpawner) *testEnv {
	t.Helper()
	return newTestEnv(t, spawner, provider.Config{
		ID: "prv_test", Harness: provider.Claude, Name: "test",
		BaseURL: "https://example.invalid", Model: "mock",
		APIKey: provider.NewSecret("sk-test-secret"),
	}, harness.Detection{
		ID: "claude", Status: harness.Available, Version: "2.1.335",
		Argv: []string{"fake-agent"},
	}, provider.LaunchSpec{
		Args: []string{"--fake-provider"},
		Env:  provider.Env{"PROVIDER_MARKER": "provider-value"},
	})
}

func newPiEnv(t *testing.T, spawner *fakeSpawner) *testEnv {
	t.Helper()
	return newTestEnv(t, spawner, provider.Config{
		ID: "prv_pi", Harness: provider.Pi, Name: "pi-test",
		BaseURL: "https://example.invalid", Model: "mock",
		APIKey: provider.NewSecret("sk-pi-secret"),
	}, harness.Detection{
		ID: "pi", Status: harness.Available, Version: "1.1.0",
		Argv: []string{"fake-pi"},
	}, provider.LaunchSpec{})
}

func createTestSession(t *testing.T, env *testEnv, spawner *fakeSpawner) (Snapshot, *fakeProcess) {
	t.Helper()
	result, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	proc, _ := spawner.last()
	return result.Session, proc
}

func TestCreateStopRemove(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)
	if snapshot.State != StateLive || snapshot.IncarnationID == "" || snapshot.WorktreeID != env.target.ID {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	if _, err := os.Stat(env.target.Path); err != nil {
		t.Fatalf("worktree path missing: %v", err)
	}
	if proc == nil {
		t.Fatal("no fake process")
	}
	if _, err := env.service.Attach(context.Background(), snapshot.ID, "client"); err != nil {
		t.Fatalf("Attach: %v", err)
	}
	stopped, err := env.service.Stop(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if stopped.State != StateExited || !stopped.ExitRequested {
		t.Fatalf("stopped = %+v", stopped)
	}
	result, err := env.service.Remove(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if result.SessionID != snapshot.ID {
		t.Fatalf("remove = %+v", result)
	}
	if _, err := os.Stat(env.target.Path); err != nil {
		t.Fatalf("worktree path was removed: %v", err)
	}
	if _, err := env.store.Worktrees().Get(context.Background(), env.target.ID); err != nil {
		t.Fatalf("worktree row was removed: %v", err)
	}
	if _, err := env.service.Get(context.Background(), snapshot.ID); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("Get after remove = %v", err)
	}
}

func TestApprovalModeAddsArgsAndPersists(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	result, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
		ApprovalMode: approval.ModeUnattended,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Session.ApprovalMode != approval.ModeUnattended {
		t.Fatalf("snapshot approval mode = %q", result.Session.ApprovalMode)
	}
	_, config := spawner.last()
	joined := strings.Join(config.Argv, " ")
	if !strings.Contains(joined, "fake-agent") ||
		!strings.Contains(joined, "--fake-provider") ||
		!strings.Contains(joined, "--dangerously-skip-permissions") {
		t.Fatalf("argv = %v", config.Argv)
	}
	if strings.Index(joined, "--dangerously-skip-permissions") < strings.Index(joined, "--fake-provider") {
		t.Fatalf("approval flag came before provider args: %v", config.Argv)
	}
	stored, err := env.store.Sessions().Get(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ApprovalMode != approval.ModeUnattended {
		t.Fatalf("stored approval mode = %q", stored.ApprovalMode)
	}
}

func TestClaudeAlwaysBypassesPermissions(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Session.ApprovalMode != approval.ModeDefault {
		t.Fatalf("approval mode = %q", created.Session.ApprovalMode)
	}
	_, config := spawner.last()
	if !strings.Contains(strings.Join(config.Argv, " "), "--dangerously-skip-permissions") {
		t.Fatalf("argv = %v", config.Argv)
	}
	if _, err := env.service.Stop(context.Background(), created.Session.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Restart(context.Background(), created.Session.ID); err != nil {
		t.Fatal(err)
	}
	_, config = spawner.last()
	if !strings.Contains(strings.Join(config.Argv, " "), "--dangerously-skip-permissions") {
		t.Fatalf("restart argv = %v", config.Argv)
	}
}

func TestCreateWithoutProviderUsesMachineConfiguration(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude",
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Session.ProviderID != "" {
		t.Fatalf("provider = %q, want machine configuration", created.Session.ProviderID)
	}
	_, config := spawner.last()
	if strings.Contains(strings.Join(config.Argv, " "), "--fake-provider") {
		t.Fatalf("provider args were injected: %v", config.Argv)
	}
	if containsEnv(config.Env, "PROVIDER_MARKER=provider-value") {
		t.Fatalf("provider env was injected: %v", config.Env)
	}
	if !strings.Contains(strings.Join(config.Argv, " "), "--dangerously-skip-permissions") {
		t.Fatalf("argv = %v", config.Argv)
	}
}

func TestResumeWithoutProviderUsesMachineConfiguration(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Stop(context.Background(), created.Session.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.Sessions().SetResumeToken(context.Background(), created.Session.ID, "resume-123", env.service.now()); err != nil {
		t.Fatal(err)
	}
	result, err := env.service.Resume(context.Background(), created.Session.ID)
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if result.Session.State != StateLive {
		t.Fatalf("resume state = %q", result.Session.State)
	}
	_, config := spawner.last()
	if !containsArgPair(config.Argv, "--resume", "resume-123") {
		t.Fatalf("resume argv = %v", config.Argv)
	}
	if strings.Contains(strings.Join(config.Argv, " "), "--fake-provider") ||
		containsEnv(config.Env, "PROVIDER_MARKER=provider-value") {
		t.Fatalf("provider overlay was injected on resume: %v %v", config.Argv, config.Env)
	}
}

func TestAttentionAckedUsesLatestExit(t *testing.T) {
	acked := testNow
	older := testNow.Add(-time.Minute)
	newer := testNow.Add(time.Minute)
	rec := hostdata.Session{AttentionAckedAt: &acked, ExitedAt: &older}
	if !attentionAcked(rec) {
		t.Fatal("acknowledgement after the exit should suppress attention")
	}
	rec.ExitedAt = &newer
	if attentionAcked(rec) {
		t.Fatal("a newer exit should raise attention again")
	}
	rec.AttentionAckedAt = nil
	if attentionAcked(rec) {
		t.Fatal("an unacknowledged exit should raise attention")
	}
}

func TestAcknowledgePersistsOnSession(t *testing.T) {
	env := newClaudeEnv(t, &fakeSpawner{})
	ctx := context.Background()
	exited := testNow
	rec := hostdata.Session{
		ID: "ses_ack", WorktreeID: env.target.ID, Title: "acknowledge me",
		Harness: "claude", State: hostdata.SessionStateExited,
		CreatedAt: testNow, UpdatedAt: testNow, ExitedAt: &exited,
	}
	if err := env.store.Sessions().Insert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	snapshot, err := env.service.Acknowledge(ctx, rec.ID)
	if err != nil {
		t.Fatalf("Acknowledge: %v", err)
	}
	if !snapshot.AttentionAcked {
		t.Fatal("acknowledged snapshot should suppress terminal attention")
	}
	stored, err := env.store.Sessions().Get(ctx, rec.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.AttentionAckedAt == nil {
		t.Fatal("acknowledgement was not persisted")
	}
}

func TestRelaunchReappliesApprovalArgs(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
		ApprovalMode: approval.ModeUnattended,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Stop(context.Background(), created.Session.ID); err != nil {
		t.Fatal(err)
	}
	restarted, err := env.service.Restart(context.Background(), created.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if restarted.Session.ApprovalMode != approval.ModeUnattended {
		t.Fatalf("restarted approval mode = %q", restarted.Session.ApprovalMode)
	}
	_, config := spawner.last()
	if !strings.Contains(strings.Join(config.Argv, " "), "--dangerously-skip-permissions") {
		t.Fatalf("restart argv = %v", config.Argv)
	}
}

type fakeTrustPreparer struct {
	err      error
	requests []trust.Request
}

func (f *fakeTrustPreparer) Prepare(_ context.Context, req trust.Request) error {
	f.requests = append(f.requests, req)
	return f.err
}

func TestUnattendedTrustFailureIsFatal(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	env.service.opts.WorkspaceTrust = &fakeTrustPreparer{err: errors.New("config is read-only")}
	_, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
		ApprovalMode: approval.ModeUnattended,
	})
	if !errors.Is(err, ErrTrustFailed) {
		t.Fatalf("create = %v, want ErrTrustFailed", err)
	}
	if len(spawner.configs) != 0 {
		t.Fatal("session spawned despite trust failure")
	}
}

func TestStandardTrustFailureIsAdvisory(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	env.service.opts.WorkspaceTrust = &fakeTrustPreparer{err: errors.New("config is read-only")}
	result, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
	})
	if err != nil {
		t.Fatalf("standard create: %v", err)
	}
	if result.Session.State != StateLive || len(spawner.configs) != 1 {
		t.Fatalf("standard session did not start: %+v", result.Session)
	}
}

func TestApprovalModeRejectsUnsupportedHarness(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	_, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "shell", ProviderID: "prv_test",
		ApprovalMode: approval.ModeUnattended,
	})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("create = %v, want ErrInvalidRequest", err)
	}
	if len(spawner.configs) != 0 {
		t.Fatal("unsupported unattended session spawned")
	}
}

func TestApprovalModeRejectsUnknownValue(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	_, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
		ApprovalMode: "bypass",
	})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("create = %v, want ErrInvalidRequest", err)
	}
}

func TestCreateRequiresReadyWorktree(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	if err := env.store.Worktrees().UpdateState(context.Background(), env.target.ID,
		hostdata.WorktreeStateMissing, "gone", testNow); err != nil {
		t.Fatal(err)
	}
	_, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test",
	})
	if !errors.Is(err, ErrWorktreeNotReady) {
		t.Fatalf("Create = %v, want ErrWorktreeNotReady", err)
	}
}

func TestMultipleSessionsPerWorktree(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	first, _ := createTestSession(t, env, spawner)
	second, _ := createTestSession(t, env, spawner)
	if first.ID == second.ID || first.WorktreeID != second.WorktreeID {
		t.Fatalf("first = %+v, second = %+v", first, second)
	}
	list, err := env.service.List(context.Background(), env.target.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("sessions = %d, want 2", len(list))
	}
	if _, err := env.service.Stop(context.Background(), first.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Remove(context.Background(), first.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Get(context.Background(), second.ID); err != nil {
		t.Fatalf("second session removed with first: %v", err)
	}
}

func TestNaturalExitClassification(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)
	proc.exit(0)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		got, err := env.service.Get(context.Background(), snapshot.ID)
		if err == nil && got.State.Terminal() {
			if got.State != StateExited || got.ExitRequested {
				t.Fatalf("natural exit = %+v", got)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("natural exit was not finalized")
}

func TestRestartCreatesNewIncarnation(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	if _, err := env.service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	result, err := env.service.Restart(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Restart: %v", err)
	}
	if result.Session.State != StateLive || result.Session.IncarnationID == snapshot.IncarnationID {
		t.Fatalf("restart = %+v", result.Session)
	}
	proc, _ := spawner.last()
	if proc == nil {
		t.Fatal("no restarted process")
	}
}

func TestResumeRequiresToken(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	if _, err := env.service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Resume(context.Background(), snapshot.ID); !errors.Is(err, ErrNoResumeToken) {
		t.Fatalf("Resume error = %v", err)
	}
}

func TestProviderSecretNotPersisted(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	createTestSession(t, env, spawner)
	data, err := os.ReadFile(env.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "sk-test-secret") || strings.Contains(string(data), "provider-value") {
		t.Fatal("provider secret persisted in database")
	}
}

func TestRestartReconcileUnavailable(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	_ = env.service.Close()
	reopened, err := New(Options{
		DataDir: env.dataDir, Store: env.store,
		Worktrees:        fakeWorktreeResolver{target: env.target},
		ProviderResolver: fakeResolver{cfg: provider.Config{ID: "prv_test", Harness: provider.Claude}},
		HarnessDetector:  fakeDetector{detection: harness.Detection{ID: "claude", Status: harness.Available, Argv: []string{"fake-agent"}}},
		ProviderFiles:    fakeProviderFiles{},
		Now:              func() time.Time { return testNow },
	})
	if err != nil {
		t.Fatal(err)
	}
	reopened.pty = ptyx.NewManager(ptyx.ManagerOptions{Spawner: &fakeSpawner{}})
	t.Cleanup(func() { _ = reopened.Close() })
	if err := reopened.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	got, err := reopened.Get(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != StateUnavailable || got.IncarnationID != "" {
		t.Fatalf("reconciled = %+v", got)
	}
}

func TestLaunchArgvAndEnv(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	createTestSession(t, env, spawner)
	_, cfg := spawner.last()
	if len(cfg.Argv) < 2 || cfg.Argv[0] != "fake-agent" || cfg.Argv[1] != "--fake-provider" {
		t.Fatalf("argv = %v", cfg.Argv)
	}
	found := false
	for _, item := range cfg.Env {
		if item == "PROVIDER_MARKER=provider-value" {
			found = true
		}
	}
	if !found {
		t.Fatalf("provider env missing: %v", cfg.Env)
	}
	if cfg.Dir != env.target.Path {
		t.Fatalf("pty dir = %q, want %q", cfg.Dir, env.target.Path)
	}
}

func TestRemoveRefusesLive(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	if _, err := env.service.Remove(context.Background(), snapshot.ID); !errors.Is(err, ErrLiveSession) {
		t.Fatalf("Remove live = %v", err)
	}
}

func TestRemoveLeavesWorktree(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	if err := os.WriteFile(filepath.Join(env.target.Path, "dirty.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Remove(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(env.target.Path, "dirty.txt")); err != nil {
		t.Fatalf("worktree content was removed: %v", err)
	}
}

func TestAttachAfterStopAndStaleIncarnation(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	terminal, err := env.service.Attach(context.Background(), snapshot.ID, "client")
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := env.service.Stop(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-terminal.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("terminal Done not closed")
	}
	if _, err := env.service.Attach(context.Background(), snapshot.ID, "after-stop"); err != nil {
		t.Fatalf("Attach after Stop: %v", err)
	}
	if _, err := env.service.Restart(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := terminal.Write([]byte("x")); !errors.Is(err, ErrStaleIncarnation) {
		t.Fatalf("stale Write = %v", err)
	}
	if stopped.IncarnationID == "" {
		t.Fatal("stopped incarnation empty")
	}
}

func TestCloseBeforeStart(t *testing.T) {
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service, err := New(Options{
		DataDir: dataDir, Store: store,
		Worktrees:        fakeWorktreeResolver{},
		ProviderResolver: fakeResolver{cfg: provider.Config{ID: "prv_test", Harness: provider.Claude}},
		HarnessDetector:  fakeDetector{detection: harness.Detection{ID: "claude", Status: harness.Available, Argv: []string{"fake-agent"}}},
		ProviderFiles:    fakeProviderFiles{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Get(context.Background(), "ses_x"); !errors.Is(err, ErrClosed) {
		t.Fatalf("Get after Close = %v", err)
	}
}

func TestSubscribeReceivesState(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	subscription, err := env.service.Subscribe(16)
	if err != nil {
		t.Fatal(err)
	}
	defer subscription.Close()
	snapshot, _ := createTestSession(t, env, spawner)
	deadline := time.After(2 * time.Second)
	for {
		select {
		case event, ok := <-subscription.Events:
			if !ok {
				t.Fatal("subscription closed")
			}
			if event.Kind == EventStateChanged && event.SessionID == snapshot.ID && event.State == StateLive {
				return
			}
		case <-deadline:
			t.Fatal("live event not received")
		}
	}
}

func TestNaturalFailureClassification(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)
	proc.exit(7)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		got, err := env.service.Get(context.Background(), snapshot.ID)
		if err == nil && got.State.Terminal() {
			if got.State != StateFailed || got.ExitCode == nil || *got.ExitCode != 7 {
				t.Fatalf("failure = %+v", got)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("failure was not finalized")
}

func TestResumeUsesStoredToken(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	if _, err := env.service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.Sessions().SetResumeToken(context.Background(), snapshot.ID, "resume-123", env.service.now()); err != nil {
		t.Fatal(err)
	}
	result, err := env.service.Resume(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if result.Session.State != StateLive || result.Session.IncarnationID == snapshot.IncarnationID {
		t.Fatalf("resume = %+v", result.Session)
	}
	_, cfg := spawner.last()
	found := false
	for i, arg := range cfg.Argv {
		if arg == "--resume" && i+1 < len(cfg.Argv) && cfg.Argv[i+1] == "resume-123" {
			found = true
		}
	}
	if !found {
		t.Fatalf("resume argv = %v", cfg.Argv)
	}
}

func TestPiSessionTokenAndDirectory(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newPiEnv(t, spawner)
	result, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "pi", ProviderID: "prv_pi",
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	rec, err := env.store.Sessions().Get(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(rec.ResumeToken, "cnv_") {
		t.Fatalf("resume token = %q", rec.ResumeToken)
	}
	_, cfg := spawner.last()
	if !containsArgPair(cfg.Argv, "--session-id", rec.ResumeToken) {
		t.Fatalf("create argv = %v", cfg.Argv)
	}
	dir := filepath.Join(env.service.opts.AgentSessionRoot, result.Session.ID, "pi")
	if !containsEnv(cfg.Env, "PI_CODING_AGENT_SESSION_DIR="+dir) {
		t.Fatalf("session dir env missing: %v", cfg.Env)
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		t.Fatalf("session dir missing: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "session.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	stopped, err := env.service.Stop(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !stopped.ResumeAvailable {
		t.Fatal("Pi resume should be available after stop")
	}
	resumed, err := env.service.Resume(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	_, cfg = spawner.last()
	if !containsArgPair(cfg.Argv, "--session", rec.ResumeToken) {
		t.Fatalf("resume argv = %v", cfg.Argv)
	}
	if resumed.Session.IncarnationID == result.Session.IncarnationID {
		t.Fatal("resume did not change incarnation")
	}
	if _, err := env.service.Stop(context.Background(), result.Session.ID); err != nil {
		t.Fatal(err)
	}
	restarted, err := env.service.Restart(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatalf("Restart: %v", err)
	}
	updated, err := env.store.Sessions().Get(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.ResumeToken == rec.ResumeToken || !strings.HasPrefix(updated.ResumeToken, "cnv_") {
		t.Fatalf("restart token = %q, old = %q", updated.ResumeToken, rec.ResumeToken)
	}
	_, cfg = spawner.last()
	if !containsArgPair(cfg.Argv, "--session-id", updated.ResumeToken) {
		t.Fatalf("restart argv = %v", cfg.Argv)
	}
	if restarted.Session.IncarnationID == resumed.Session.IncarnationID {
		t.Fatal("restart did not change incarnation")
	}
	if _, err := env.service.Stop(context.Background(), result.Session.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Remove(context.Background(), result.Session.ID); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := os.Stat(filepath.Join(env.service.opts.AgentSessionRoot, result.Session.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("agent session dir survived Remove: %v", err)
	}
}

func TestPiResumeRequiresSessionData(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newPiEnv(t, spawner)
	result, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: "pi", ProviderID: "prv_pi",
	})
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := env.service.Stop(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.ResumeAvailable {
		t.Fatal("resume advertised without session data")
	}
	if _, err := env.service.Resume(context.Background(), result.Session.ID); !errors.Is(err, ErrResumeDataMissing) {
		t.Fatalf("Resume = %v", err)
	}
}

func containsArgPair(argv []string, flag, value string) bool {
	for i := 0; i+1 < len(argv); i++ {
		if argv[i] == flag && argv[i+1] == value {
			return true
		}
	}
	return false
}

func containsEnv(env []string, want string) bool {
	for _, item := range env {
		if item == want {
			return true
		}
	}
	return false
}
