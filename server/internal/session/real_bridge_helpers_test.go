package session_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/agentbridge"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

type e2eWorktrees struct{ target hostdata.WorktreeTarget }

func (w e2eWorktrees) ResolveForSession(context.Context, string) (hostdata.WorktreeTarget, error) {
	return w.target, nil
}

func (w e2eWorktrees) ResolveSessionDirectory(_ context.Context, worktreeID, cwd string) (hostdata.WorktreeDirectory, error) {
	absolute := w.target.Path
	if cwd != "" {
		absolute = filepath.Join(absolute, filepath.FromSlash(cwd))
	}
	return hostdata.WorktreeDirectory{WorktreeID: worktreeID, Relative: cwd, Path: absolute}, nil
}

type e2eDetector struct {
	id   string
	argv []string
}

func (d e2eDetector) Detect(context.Context, harness.Definition) (harness.Detection, error) {
	return harness.Detection{ID: d.id, Status: harness.Available, Version: "e2e", Argv: d.argv}, nil
}

func (d e2eDetector) Environ() []string { return os.Environ() }

type e2eResolver struct{ cfg provider.Config }

func (r e2eResolver) Resolve(context.Context, string) (provider.Config, error) { return r.cfg, nil }

// realBridgeEnv is one isolated host service speaking to a real icode-bridge
// process and real harnesses. Tests are opt-in and consume provider tokens.
//
// Required environment:
//
//	ICODE_E2E_BRIDGE_NODE, ICODE_E2E_BRIDGE_SCRIPT  built bridge command
//	ICODE_E2E_CLAUDE/CODEX/OPENCODE/PI              harness executables
//	ANTHROPIC_AUTH_TOKEN                            provider credential
type realBridgeEnv struct {
	service      *session.Service
	store        *hostdata.Store
	worktreeID   string
	worktreePath string
}

// bridgeE2ECommand returns the node/script pair for a built bridge.
func bridgeE2ECommand(t *testing.T) []string {
	t.Helper()
	node := os.Getenv("ICODE_E2E_BRIDGE_NODE")
	script := os.Getenv("ICODE_E2E_BRIDGE_SCRIPT")
	if node == "" || script == "" {
		t.Skip("set ICODE_E2E_BRIDGE_NODE and ICODE_E2E_BRIDGE_SCRIPT")
	}
	return []string{node, script}
}

// e2eBinary resolves a harness executable, falling back to PATH.
func e2eBinary(t *testing.T, envName, fallback string) string {
	t.Helper()
	if value := os.Getenv(envName); value != "" {
		return value
	}
	path, err := exec.LookPath(fallback)
	if err != nil {
		t.Skipf("%s is not installed (set %s)", fallback, envName)
	}
	return path
}

// deepSeekConfig builds the provider config used by the real e2e tests. The
// token is read from the environment and never logged or passed via argv.
func deepSeekConfig(t *testing.T, harnessID provider.Harness) provider.Config {
	t.Helper()
	token := os.Getenv("ANTHROPIC_AUTH_TOKEN")
	if token == "" {
		t.Skip("ANTHROPIC_AUTH_TOKEN is required for the real provider")
	}
	return provider.Config{
		ID: "prv_e2e", Harness: harnessID, Name: "e2e",
		BaseURL: "https://api.deepseek.com/v1", Model: "deepseek-flash",
		APIKey: provider.NewSecret(token),
	}
}

func newRealBridgeEnv(t *testing.T, harnessID string, argv []string, providerCfg *provider.Config, command []string) *realBridgeEnv {
	t.Helper()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	worktreePath := t.TempDir()
	initE2ERepo(t, worktreePath)
	repo := hostdata.Repository{
		ID: "repo_e2e", Path: worktreePath, PathKey: hostdata.PathKey(worktreePath),
		Name: "e2e", DefaultBranch: "main", CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	primary := hostdata.Worktree{
		ID: "wt_e2e", RepoID: repo.ID, Kind: hostdata.WorktreeKindPrimary,
		Path: worktreePath, PathKey: hostdata.PathKey(worktreePath), Branch: "main",
		BaseRef: "main", BaseOID: "0123456789abcdef0123456789abcdef01234567",
		State: hostdata.WorktreeStateReady, CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	ctx := context.Background()
	if err := store.WithTx(ctx, func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(ctx, repo, primary)
	}); err != nil {
		t.Fatal(err)
	}
	if harnessID == "claude" {
		sanitizeClaudeEnv(t, dataDir)
	}
	if harnessID == "codex" {
		// Keep Codex thread state inside the test directory instead of the
		// operator's real CODEX_HOME.
		codexHome := filepath.Join(dataDir, "codex-home")
		if err := os.MkdirAll(codexHome, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Setenv("CODEX_HOME", codexHome); err != nil {
			t.Fatal(err)
		}
	}
	opts := session.Options{
		DataDir: dataDir, Store: store,
		Worktrees:       e2eWorktrees{target: hostdata.WorktreeTarget{ID: primary.ID, Path: worktreePath}},
		HarnessDetector: e2eDetector{id: harnessID, argv: argv},
		Chat:            agentbridge.New(agentbridge.Options{Command: command}),
	}
	if providerCfg != nil {
		opts.ProviderResolver = e2eResolver{cfg: *providerCfg}
	}
	service, err := session.New(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(ctx); err != nil {
		t.Fatal(err)
	}
	return &realBridgeEnv{
		service: service, store: store,
		worktreeID: primary.ID, worktreePath: worktreePath,
	}
}

// sanitizeClaudeEnv keeps a nested test run from being treated as an active
// Claude Code session by the Agent SDK.
func sanitizeClaudeEnv(t *testing.T, dataDir string) {
	t.Helper()
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		if name == "CLAUDECODE" || name == "CLAUDE_PID" || strings.HasPrefix(name, "CLAUDE_CODE_") {
			if err := os.Unsetenv(name); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := os.Setenv("CLAUDE_CODE_TMPDIR", filepath.Join(dataDir, "claude-tmp")); err != nil {
		t.Fatal(err)
	}
}

func initE2ERepo(t *testing.T, dir string) {
	t.Helper()
	run := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# bridge e2e\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run("add", "-A")
	run("-c", "user.email=e2e@icode.test", "-c", "user.name=iCode E2E", "commit", "-q", "-m", "baseline")
}

func (e *realBridgeEnv) create(t *testing.T, harnessID, providerID string, mode session.ChatPermissionMode) session.Snapshot {
	t.Helper()
	result, err := e.service.Create(context.Background(), session.CreateRequest{
		WorktreeID: e.worktreeID, Harness: harnessID, Kind: session.KindChat,
		ProviderID: providerID, PermissionMode: mode,
	})
	if err != nil {
		t.Fatalf("create %s: %v", harnessID, err)
	}
	return result.Session
}

func (e *realBridgeEnv) history(sessionID string) (session.ChatHistoryPage, error) {
	return e.service.ChatHistory(context.Background(), sessionID, 0, 200)
}

func (e *realBridgeEnv) awaitTurn(sessionID, turnID string, timeout time.Duration) (hostdata.ChatTurn, error) {
	deadline := time.Now().Add(timeout)
	var last error
	for time.Now().Before(deadline) {
		page, err := e.history(sessionID)
		if err == nil {
			for _, turn := range page.Turns {
				if turn.TurnID != turnID {
					continue
				}
				switch turn.State {
				case "completed", "failed", "cancelled":
					return turn, nil
				}
			}
		} else {
			last = err
		}
		time.Sleep(100 * time.Millisecond)
	}
	if last != nil {
		return hostdata.ChatTurn{}, fmt.Errorf("turn %s did not finish: %w", turnID, last)
	}
	return hostdata.ChatTurn{}, fmt.Errorf("turn %s did not finish", turnID)
}

func (e *realBridgeEnv) awaitTurnState(sessionID, turnID, state string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		page, err := e.history(sessionID)
		if err == nil {
			for _, turn := range page.Turns {
				if turn.TurnID == turnID && turn.State == state {
					return nil
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return fmt.Errorf("turn %s did not reach %s", turnID, state)
}

func (e *realBridgeEnv) awaitRequest(sessionID, kind, state string, timeout time.Duration) (hostdata.ChatRequest, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		page, err := e.history(sessionID)
		if err == nil {
			for _, request := range page.Requests {
				if request.Kind == kind && request.State == state {
					return request, nil
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return hostdata.ChatRequest{}, fmt.Errorf("%s request did not reach %s", kind, state)
}

func (e *realBridgeEnv) awaitMessage(sessionID, contains string, timeout time.Duration) (hostdata.ChatItem, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		page, err := e.history(sessionID)
		if err == nil {
			for _, item := range page.Items {
				if item.Kind != "message.completed" {
					continue
				}
				var payload struct {
					Text string `json:"text"`
				}
				if json.Unmarshal([]byte(item.Payload), &payload) != nil {
					continue
				}
				if strings.Contains(strings.ToUpper(payload.Text), strings.ToUpper(contains)) {
					return item, nil
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return hostdata.ChatItem{}, fmt.Errorf("message containing %q did not appear", contains)
}

func (e *realBridgeEnv) promptAndComplete(t *testing.T, sessionID, text string) string {
	t.Helper()
	turnID, err := e.service.PromptChat(context.Background(), sessionID, text)
	if err != nil {
		t.Fatalf("prompt: %v", err)
	}
	turn, err := e.awaitTurn(sessionID, turnID, 120*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if turn.State != "completed" {
		t.Fatalf("turn %s ended as %s (%s)", turnID, turn.State, turn.ErrorMessage)
	}
	return turnID
}
