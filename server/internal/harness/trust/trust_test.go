package trust

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func service(t *testing.T, env ...string) (*Service, string) {
	t.Helper()
	home := t.TempDir()
	return New(Options{HomeDir: home, Env: env}), home
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestClaudeCreatesAndPreservesConfig(t *testing.T) {
	svc, home := service(t)
	path := filepath.Join(home, ".claude.json")
	if err := os.WriteFile(path, []byte(`{"numStartups":3,"projects":{"/other":{"allowedTools":["Read"]}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	worktree := "/worktrees/claude"
	if err := svc.Prepare(context.Background(), Request{Harness: "claude", WorktreePath: worktree}); err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if err := json.Unmarshal([]byte(readFile(t, path)), &root); err != nil {
		t.Fatal(err)
	}
	if root["numStartups"] != float64(3) {
		t.Fatalf("unrelated top-level key lost: %#v", root)
	}
	projects := root["projects"].(map[string]any)
	other := projects["/other"].(map[string]any)
	if len(other) != 1 || other["allowedTools"] == nil {
		t.Fatalf("other project changed: %#v", other)
	}
	entry := projects[worktree].(map[string]any)
	if entry["hasTrustDialogAccepted"] != true {
		t.Fatalf("trust entry = %#v", entry)
	}

	// A second prepare is a no-op and keeps the document valid.
	if err := svc.Prepare(context.Background(), Request{Harness: "claude", WorktreePath: worktree}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(readFile(t, path), `"hasTrustDialogAccepted": true`) {
		t.Fatal("trust entry missing after idempotent prepare")
	}
}

func TestClaudeRejectsMalformedJSON(t *testing.T) {
	svc, home := service(t)
	path := filepath.Join(home, ".claude.json")
	original := []byte(`{"projects":`)
	if err := os.WriteFile(path, original, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.Prepare(context.Background(), Request{Harness: "claude", WorktreePath: "/wt"}); err == nil {
		t.Fatal("malformed config did not fail")
	}
	if got := readFile(t, path); got != string(original) {
		t.Fatalf("malformed config was rewritten: %q", got)
	}
}

func TestCodexPreservesCommentsAndTables(t *testing.T) {
	svc, home := service(t)
	path := filepath.Join(home, ".codex", "config.toml")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	original := "# keep me\r\n[projects.'/other']\r\ntrust_level = \"untrusted\"\r\n\r\n[other]\r\nkey = \"value\"\r\n"
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	worktree := "/worktrees/codex"
	if err := svc.Prepare(context.Background(), Request{Harness: "codex", WorktreePath: worktree}); err != nil {
		t.Fatal(err)
	}
	got := readFile(t, path)
	if !strings.Contains(got, "# keep me\r\n") {
		t.Fatalf("comment lost: %q", got)
	}
	if !strings.Contains(got, "[projects.'"+codexProjectKey(worktree)+"']\r\ntrust_level = \"trusted\"") {
		t.Fatalf("trust table missing: %q", got)
	}
	if !strings.Contains(got, "[other]\r\nkey = \"value\"") {
		t.Fatalf("unrelated table lost: %q", got)
	}
	if !strings.Contains(got, "trust_level = \"untrusted\"") {
		t.Fatalf("other project entry changed: %q", got)
	}
}

func TestCodexInsertsIntoExistingProjectTable(t *testing.T) {
	svc, home := service(t)
	path := filepath.Join(home, ".codex", "config.toml")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	worktree := "/worktrees/existing"
	key := codexProjectKey(worktree)
	original := "[projects.'" + key + "']\nfoo = 1\n\n[other]\nkey = \"value\"\n"
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.Prepare(context.Background(), Request{Harness: "codex", WorktreePath: worktree}); err != nil {
		t.Fatal(err)
	}
	got := readFile(t, path)
	want := "[projects.'" + key + "']\ntrust_level = \"trusted\"\nfoo = 1\n\n[other]\nkey = \"value\"\n"
	if got != want {
		t.Fatalf("config = %q, want %q", got, want)
	}
}

func TestEnvOverrides(t *testing.T) {
	home := t.TempDir()
	claudeDir := filepath.Join(home, "claude-home")
	codexHome := filepath.Join(home, "codex-home")
	svc := New(Options{
		HomeDir: home,
		Env:     []string{"CLAUDE_CONFIG_DIR=" + claudeDir, "CODEX_HOME=" + codexHome},
	})
	if err := svc.Prepare(context.Background(), Request{Harness: "claude", WorktreePath: "/wt/c"}); err != nil {
		t.Fatal(err)
	}
	if err := svc.Prepare(context.Background(), Request{Harness: "codex", WorktreePath: "/wt/x"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(readFile(t, filepath.Join(claudeDir, ".claude.json")), "/wt/c") {
		t.Fatal("Claude override was not used")
	}
	if !strings.Contains(readFile(t, filepath.Join(codexHome, "config.toml")), codexProjectKey("/wt/x")) {
		t.Fatal("Codex override was not used")
	}
	if _, err := os.Stat(filepath.Join(home, ".claude.json")); !os.IsNotExist(err) {
		t.Fatalf("default Claude config should not exist: %v", err)
	}
}

func TestOtherHarnessesAreNoOps(t *testing.T) {
	svc, home := service(t)
	for _, harness := range []string{"opencode", "pi", "antigravity", "shell"} {
		if err := svc.Prepare(context.Background(), Request{Harness: harness, WorktreePath: "/wt"}); err != nil {
			t.Fatalf("%s: %v", harness, err)
		}
	}
	entries, err := os.ReadDir(home)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("unsupported harness wrote files: %v", entries)
	}
}

func TestMissingWorktreePathFails(t *testing.T) {
	svc, _ := service(t)
	if err := svc.Prepare(context.Background(), Request{Harness: "claude"}); err == nil {
		t.Fatal("empty worktree path did not fail")
	}
}
