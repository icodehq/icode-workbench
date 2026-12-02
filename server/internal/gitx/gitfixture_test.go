package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

var testHome string

func TestMain(m *testing.M) {
	home, err := os.MkdirTemp("", "gitx-test-home-")
	if err != nil {
		panic(err)
	}
	testHome = home
	code := m.Run()
	_ = os.RemoveAll(home)
	os.Exit(code)
}

// testEnv returns os.Environ with the given keys replaced (case-insensitively,
// which also covers Windows variables).
func testEnv(overrides map[string]string) []string {
	base := os.Environ()
	out := make([]string, 0, len(base)+len(overrides))
	for _, entry := range base {
		name, _, ok := strings.Cut(entry, "=")
		if ok {
			skip := false
			for key := range overrides {
				if strings.EqualFold(name, key) {
					skip = true
					break
				}
			}
			if skip {
				continue
			}
		}
		out = append(out, entry)
	}
	for key, value := range overrides {
		out = append(out, key+"="+value)
	}
	return out
}

// baseTestEnv is deterministic: isolated HOME, no system config, fixed
// identity and dates, UTC.
func baseTestEnv() []string {
	return testEnv(map[string]string{
		"HOME":                testHome,
		"USERPROFILE":         testHome,
		"GIT_CONFIG_NOSYSTEM": "1",
		"GIT_AUTHOR_NAME":     "iCode Test",
		"GIT_AUTHOR_EMAIL":    "test@icode.invalid",
		"GIT_COMMITTER_NAME":  "iCode Test",
		"GIT_COMMITTER_EMAIL": "test@icode.invalid",
		"GIT_AUTHOR_DATE":     "2020-01-01T00:00:00Z",
		"GIT_COMMITTER_DATE":  "2020-01-01T00:00:00Z",
		"TZ":                  "UTC",
		"GIT_TERMINAL_PROMPT": "0",
	})
}

func newTestRunner(t *testing.T) (*execx.Local, error) {
	t.Helper()
	return execx.NewLocal(execx.Options{BaseEnv: baseTestEnv()})
}

func newTestEngine(t *testing.T) *Engine {
	t.Helper()
	runner, err := newTestRunner(t)
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	engine, err := New(runner, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return engine
}

func newLimitedEngine(t *testing.T, limit int) (*Engine, error) {
	t.Helper()
	runner, err := newTestRunner(t)
	if err != nil {
		return nil, err
	}
	return New(runner, Options{ProbeDir: t.TempDir(), StatusLimit: limit})
}

func requireGit(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
}

func gitCommand(dir string, args ...string) *exec.Cmd {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = baseTestEnv()
	return cmd
}

func gitRun(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := gitCommand(dir, args...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

// gitRunNoFail is for assertions about expected command failures.
func gitRunNoFail(t *testing.T, dir string, args ...string) (string, error) {
	t.Helper()
	out, err := gitCommand(dir, args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func initRepo(t *testing.T) string {
	t.Helper()
	requireGit(t)
	dir := t.TempDir()
	gitRun(t, dir, "init")
	gitRun(t, dir, "symbolic-ref", "HEAD", "refs/heads/main")
	gitRun(t, dir, "config", "core.autocrlf", "false")
	gitRun(t, dir, "config", "commit.gpgsign", "false")
	gitRun(t, dir, "config", "user.name", "iCode Test")
	gitRun(t, dir, "config", "user.email", "test@icode.invalid")
	return dir
}

func writeFile(t *testing.T, dir, rel, content string) {
	t.Helper()
	path := filepath.Join(dir, rel)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
}

func commitAll(t *testing.T, dir, message string) string {
	t.Helper()
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-m", message)
	return gitRun(t, dir, "rev-parse", "HEAD")
}

func openWorktree(t *testing.T, engine *Engine, dir string) *Worktree {
	t.Helper()
	wt, err := engine.OpenWorktree(context.Background(), dir)
	if err != nil {
		t.Fatalf("OpenWorktree(%s): %v", dir, err)
	}
	return wt
}

func entriesOfArea(entries []StatusEntry, area StatusArea) []StatusEntry {
	var result []StatusEntry
	for _, entry := range entries {
		if entry.Area == area {
			result = append(result, entry)
		}
	}
	return result
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
