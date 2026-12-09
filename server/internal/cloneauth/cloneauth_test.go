package cloneauth

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

func requireGit(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
}

func testEnv(home string) []string {
	out := make([]string, 0, len(os.Environ())+6)
	for _, entry := range os.Environ() {
		name, _, ok := strings.Cut(entry, "=")
		if ok && (strings.EqualFold(name, "HOME") || strings.EqualFold(name, "USERPROFILE") ||
			strings.EqualFold(name, "GIT_CONFIG_NOSYSTEM") || strings.EqualFold(name, "XDG_CONFIG_HOME")) {
			continue
		}
		out = append(out, entry)
	}
	return append(out,
		"HOME="+home, "USERPROFILE="+home, "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=iCode Test", "GIT_AUTHOR_EMAIL=test@icode.invalid",
		"GIT_COMMITTER_NAME=iCode Test", "GIT_COMMITTER_EMAIL=test@icode.invalid",
		"GIT_TERMINAL_PROMPT=0",
	)
}

func run(t *testing.T, env []string, dir string, argv ...string) string {
	t.Helper()
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %v\n%s", argv, err, out)
	}
	return string(out)
}

func TestAttemptAnswersOnlyTheBoundRequest(t *testing.T) {
	dataDir := t.TempDir()
	attempt, err := NewAttempt(dataDir, Credential{
		URL: "https://example.com/org/repo.git", Username: "alice", Password: []byte("token"),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer attempt.Dispose()
	helper := filepath.Join(attempt.Dir, "helper.sh")

	cmd := exec.Command("sh", helper)
	cmd.Stdin = strings.NewReader("protocol=https\nhost=example.com\npath=/org/repo.git\n\n")
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("helper: %v", err)
	}
	if got := string(out); !strings.Contains(got, "username=alice") || !strings.Contains(got, "password=token") {
		t.Fatalf("helper output = %q", got)
	}

	wrong := exec.Command("sh", helper)
	wrong.Stdin = strings.NewReader("protocol=https\nhost=evil.example\npath=/org/repo.git\n\n")
	out, _ = wrong.Output()
	if len(out) != 0 {
		t.Fatalf("helper answered a different host: %q", out)
	}
}

func TestSaveCredentialUsesRepoLocalHelper(t *testing.T) {
	requireGit(t)
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("sh is unavailable")
	}
	home := t.TempDir()
	env := testEnv(home)
	repoDir := t.TempDir()
	run(t, env, repoDir, "git", "init", "-q")
	run(t, env, repoDir, "git", "config", "user.name", "iCode Test")
	run(t, env, repoDir, "git", "config", "user.email", "test@icode.invalid")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run(t, env, repoDir, "git", "add", "-A")
	run(t, env, repoDir, "git", "commit", "-qm", "initial")
	// A hostile global helper must be reset by the URL-scoped local value.
	run(t, env, home, "git", "config", "--global", "credential.helper",
		"!f() { echo username=global; echo password=global; }; f")

	runner, err := execx.NewLocal(execx.Options{BaseEnv: env})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := gitx.New(runner, gitx.Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	credential := Credential{
		URL: "https://example.com/org/repo.git", Username: "alice", Password: []byte("token"),
	}
	if err := SaveCredential(context.Background(), engine, repoDir, credential); err != nil {
		t.Fatal(err)
	}
	helper := HelperPath(filepath.Join(repoDir, ".git"))
	if runtime.GOOS != "windows" {
		// Windows has no Unix permission bits; Chmod is a no-op there.
		if info, err := os.Stat(helper); err != nil || info.Mode().Perm()&0o077 != 0 {
			t.Fatalf("helper mode = %v err=%v", info, err)
		}
		for _, name := range []string{"secret", "host", "path"} {
			info, err := os.Stat(filepath.Join(filepath.Dir(helper), name))
			if err != nil {
				t.Fatal(err)
			}
			if info.Mode().Perm()&0o077 != 0 {
				t.Fatalf("%s mode = %o", name, info.Mode().Perm())
			}
		}
	}

	fill := exec.Command("git", "credential", "fill")
	fill.Dir = repoDir
	fill.Env = env
	fill.Stdin = strings.NewReader("protocol=https\nhost=example.com\npath=/org/repo.git\n\n")
	out, err := fill.Output()
	if err != nil {
		t.Fatalf("git credential fill: %v", err)
	}
	text := string(out)
	if !strings.Contains(text, "username=alice") || !strings.Contains(text, "password=token") {
		t.Fatalf("credential fill = %q", text)
	}
	if strings.Contains(text, "global") {
		t.Fatalf("global helper was used: %q", text)
	}
}
