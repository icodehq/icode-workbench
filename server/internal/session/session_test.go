package session

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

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

func (p *fakeProcess) configWrites() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.writes.String()
}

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

func gitRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.com")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	run("init", "-q")
	run("commit", "--allow-empty", "-q", "-m", "init")
	return dir
}

func newTestService(t *testing.T, spawner *fakeSpawner) (*Service, string) {
	t.Helper()
	repo := gitRepo(t)
	cfg := provider.Config{
		ID: "prv_test", Harness: provider.Claude, Name: "test",
		BaseURL: "https://example.invalid", Model: "mock",
		APIKey: provider.NewSecret("sk-test-secret"),
	}
	opts := Options{
		DataDir:          t.TempDir(),
		ProviderResolver: fakeResolver{cfg: cfg},
		HarnessDetector: fakeDetector{detection: harness.Detection{
			ID: "claude", Status: harness.Available, Version: "2.1.335",
			Argv: []string{"fake-agent"},
		}},
		ProviderFiles: fakeProviderFiles{spec: provider.LaunchSpec{
			Args: []string{"--fake-provider"},
			Env:  provider.Env{"PROVIDER_MARKER": "provider-value"},
		}},
	}
	service, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	service.pty = ptyx.NewManager(ptyx.ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	return service, repo
}

func createTestSession(t *testing.T, service *Service, spawner *fakeSpawner, repo string) (Snapshot, *fakeProcess) {
	t.Helper()
	result, err := service.Create(context.Background(), CreateRequest{
		RepositoryID: "repo_test", RepositoryPath: repo, Harness: "claude", ProviderID: "prv_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	proc, _ := spawner.last()
	return result.Session, proc
}

func TestCreateStopRemove(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, proc := createTestSession(t, service, spawner, repo)
	if snapshot.State != StateLive || snapshot.IncarnationID == "" {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	if snapshot.Worktree.Branch != "icode/"+snapshot.ID {
		t.Fatalf("branch = %q", snapshot.Worktree.Branch)
	}
	if _, err := os.Stat(snapshot.Worktree.Path); err != nil {
		t.Fatalf("worktree missing: %v", err)
	}
	if proc == nil {
		t.Fatal("no fake process")
	}
	if _, err := service.Attach(context.Background(), snapshot.ID, "client"); err != nil {
		t.Fatalf("Attach: %v", err)
	}
	stopped, err := service.Stop(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if stopped.State != StateExited || !stopped.ExitRequested {
		t.Fatalf("stopped = %+v", stopped)
	}
	result, err := service.Remove(context.Background(), snapshot.ID, RemoveOptions{DeleteBranch: true})
	if err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if !result.WorktreeRemoved || !result.BranchDeleted {
		t.Fatalf("remove = %+v", result)
	}
	if _, err := os.Stat(snapshot.Worktree.Path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("worktree still exists: %v", err)
	}
	if _, err := service.Get(context.Background(), snapshot.ID); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("Get after remove = %v", err)
	}
}

func TestNaturalExitClassification(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, proc := createTestSession(t, service, spawner, repo)
	proc.exit(0)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		got, err := service.Get(context.Background(), snapshot.ID)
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
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	if _, err := service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	result, err := service.Restart(context.Background(), snapshot.ID)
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
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	if _, err := service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Resume(context.Background(), snapshot.ID); !errors.Is(err, ErrNoResumeToken) {
		t.Fatalf("Resume error = %v", err)
	}
}

func TestProviderSecretNotPersisted(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	createTestSession(t, service, spawner, repo)
	data, err := os.ReadFile(service.opts.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "sk-test-secret") || strings.Contains(string(data), "provider-value") {
		t.Fatal("provider secret persisted in database")
	}
}

func TestRestartReconcileUnavailable(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	_ = service.Close()
	reopened, err := New(service.opts)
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
	service, repo := newTestService(t, spawner)
	createTestSession(t, service, spawner, repo)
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
}

func TestRemoveRefusesLive(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	if _, err := service.Remove(context.Background(), snapshot.ID, RemoveOptions{}); !errors.Is(err, ErrLiveSession) {
		t.Fatalf("Remove live = %v", err)
	}
}

func TestRemoveForceDirty(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	if err := os.WriteFile(filepath.Join(snapshot.Worktree.Path, "dirty.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	result, err := service.Remove(context.Background(), snapshot.ID, RemoveOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if !result.WorktreeRemoved || !result.BranchRetained || result.DiscardedFiles < 1 {
		t.Fatalf("remove = %+v", result)
	}
}

func TestRemoveForceUnmergedBranch(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	runGit(t, snapshot.Worktree.Path, "add", ".")
	runGit(t, snapshot.Worktree.Path, "commit", "--allow-empty", "-q", "-m", "work")
	if _, err := service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	result, err := service.Remove(context.Background(), snapshot.ID, RemoveOptions{DeleteBranch: true})
	if err != nil {
		t.Fatal(err)
	}
	if !result.BranchDeleted || result.DiscardedCommits < 1 || !result.DiscardedCommitsExact {
		t.Fatalf("remove = %+v", result)
	}
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.com")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func TestAttachAfterStopAndStaleIncarnation(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	terminal, err := service.Attach(context.Background(), snapshot.ID, "client")
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := service.Stop(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-terminal.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("terminal Done not closed")
	}
	if _, err := service.Attach(context.Background(), snapshot.ID, "after-stop"); err != nil {
		t.Fatalf("Attach after Stop: %v", err)
	}
	if _, err := service.Restart(context.Background(), snapshot.ID); err != nil {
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
	service, err := New(Options{DataDir: t.TempDir()})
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
	service, repo := newTestService(t, spawner)
	subscription, err := service.Subscribe(16)
	if err != nil {
		t.Fatal(err)
	}
	defer subscription.Close()
	snapshot, _ := createTestSession(t, service, spawner, repo)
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
	service, repo := newTestService(t, spawner)
	snapshot, proc := createTestSession(t, service, spawner, repo)
	proc.exit(7)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		got, err := service.Get(context.Background(), snapshot.ID)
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
	service, repo := newTestService(t, spawner)
	snapshot, _ := createTestSession(t, service, spawner, repo)
	if _, err := service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatal(err)
	}
	if err := service.store.setResumeToken(context.Background(), snapshot.ID, "resume-123", service.nowMillis()); err != nil {
		t.Fatal(err)
	}
	result, err := service.Resume(context.Background(), snapshot.ID)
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

func newPiTestService(t *testing.T, spawner *fakeSpawner) (*Service, string) {
	t.Helper()
	repo := gitRepo(t)
	cfg := provider.Config{
		ID: "prv_pi", Harness: provider.Pi, Name: "pi-test",
		BaseURL: "https://example.invalid", Model: "mock",
		APIKey: provider.NewSecret("sk-pi-secret"),
	}
	service, err := New(Options{
		DataDir:          t.TempDir(),
		ProviderResolver: fakeResolver{cfg: cfg},
		HarnessDetector: fakeDetector{detection: harness.Detection{
			ID: "pi", Status: harness.Available, Version: "1.1.0",
			Argv: []string{"fake-pi"},
		}},
		ProviderFiles: fakeProviderFiles{},
	})
	if err != nil {
		t.Fatal(err)
	}
	service.pty = ptyx.NewManager(ptyx.ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	return service, repo
}

func TestPiSessionTokenAndDirectory(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newPiTestService(t, spawner)
	result, err := service.Create(context.Background(), CreateRequest{
		RepositoryID: "repo_pi", RepositoryPath: repo, Harness: "pi", ProviderID: "prv_pi",
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	rec, err := service.store.get(context.Background(), result.Session.ID)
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
	dir := filepath.Join(service.opts.AgentSessionRoot, result.Session.ID, "pi")
	if !containsEnv(cfg.Env, "PI_CODING_AGENT_SESSION_DIR="+dir) {
		t.Fatalf("session dir env missing: %v", cfg.Env)
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		t.Fatalf("session dir missing: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "session.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	stopped, err := service.Stop(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !stopped.ResumeAvailable {
		t.Fatal("Pi resume should be available after stop")
	}
	resumed, err := service.Resume(context.Background(), result.Session.ID)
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
	if _, err := service.Stop(context.Background(), result.Session.ID); err != nil {
		t.Fatal(err)
	}
	restarted, err := service.Restart(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatalf("Restart: %v", err)
	}
	updated, err := service.store.get(context.Background(), result.Session.ID)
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
	if _, err := service.Stop(context.Background(), result.Session.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Remove(context.Background(), result.Session.ID, RemoveOptions{}); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := os.Stat(filepath.Join(service.opts.AgentSessionRoot, result.Session.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("agent session dir survived Remove: %v", err)
	}
}

func TestPiResumeRequiresSessionData(t *testing.T) {
	spawner := &fakeSpawner{}
	service, repo := newPiTestService(t, spawner)
	result, err := service.Create(context.Background(), CreateRequest{
		RepositoryID: "repo_pi", RepositoryPath: repo, Harness: "pi", ProviderID: "prv_pi",
	})
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := service.Stop(context.Background(), result.Session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.ResumeAvailable {
		t.Fatal("resume advertised without session data")
	}
	if _, err := service.Resume(context.Background(), result.Session.ID); !errors.Is(err, ErrResumeDataMissing) {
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
