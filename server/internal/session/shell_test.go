package session

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/approval"
)

func fakeShellFile(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	name := "fake-shell"
	if runtime.GOOS == "windows" {
		name = "fake-shell.exe"
	}
	shell := filepath.Join(dir, name)
	if err := os.WriteFile(shell, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatalf("write fake shell: %v", err)
	}
	return shell
}

func envValueContains(env []string, prefix string) bool {
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return true
		}
	}
	return false
}

func TestResolveShellArgv(t *testing.T) {
	shell := fakeShellFile(t)
	baseEnv := make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(entry, "SHELL=") {
			baseEnv = append(baseEnv, entry)
		}
	}
	argv, err := resolveShellArgv(runtime.GOOS, append(baseEnv, "SHELL="+shell))
	if err != nil {
		t.Fatalf("resolve with SHELL: %v", err)
	}
	if len(argv) == 0 || argv[0] != shell {
		t.Fatalf("argv = %v, want %s", argv, shell)
	}
	if runtime.GOOS == "darwin" && (len(argv) != 2 || argv[1] != "-l") {
		t.Fatalf("macOS argv = %v, want login -l", argv)
	}
	missing := filepath.Join(t.TempDir(), "missing-shell")
	if _, err := resolveShellArgv(runtime.GOOS, []string{"SHELL=" + missing}); err == nil {
		t.Fatal("missing SHELL path resolved")
	}
	winDir := t.TempDir()
	cmd := filepath.Join(winDir, "cmd.exe")
	if err := os.WriteFile(cmd, []byte("x"), 0o644); err != nil {
		t.Fatalf("write cmd.exe: %v", err)
	}
	winArgv, err := resolveShellArgv("windows", []string{"PATH=" + winDir})
	if err != nil || len(winArgv) != 1 || winArgv[0] != cmd {
		t.Fatalf("windows resolve = %v, %v; want %s", winArgv, err, cmd)
	}
}

func TestCreateShellSessionWithCwd(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	shell := fakeShellFile(t)
	t.Setenv("SHELL", shell)
	nested := filepath.Join(env.target.Path, "src", "ui")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	result, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: ShellHarness, Cwd: "src/ui",
	})
	if err != nil {
		t.Fatalf("Create shell: %v", err)
	}
	session := result.Session
	if session.Harness != ShellHarness || session.Kind != KindTerminal ||
		session.Cwd != "src/ui" || session.Title != "ui" ||
		session.State != StateLive || session.ResumeAvailable {
		t.Fatalf("snapshot = %+v", session)
	}
	proc, config := spawner.last()
	if proc == nil {
		t.Fatal("no fake process spawned")
	}
	if config.Dir != nested {
		t.Fatalf("Dir = %q, want %q", config.Dir, nested)
	}
	if len(config.Argv) == 0 || config.Argv[0] != shell {
		t.Fatalf("Argv = %v, want shell %s", config.Argv, shell)
	}
	if runtime.GOOS != "windows" && !envValueContains(config.Env, "PWD="+nested) {
		t.Fatalf("PWD missing from shell env: %v", config.Env)
	}
	stored, err := env.store.Sessions().Get(context.Background(), session.ID)
	if err != nil || stored.Cwd != "src/ui" {
		t.Fatalf("stored session = %+v, %v", stored, err)
	}

	root, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: ShellHarness,
	})
	if err != nil {
		t.Fatalf("Create root shell: %v", err)
	}
	if root.Session.Cwd != "" || root.Session.Title != "Shell" {
		t.Fatalf("root shell = %+v", root.Session)
	}
	_, rootConfig := spawner.last()
	if rootConfig.Dir != env.target.Path {
		t.Fatalf("root Dir = %q, want %q", rootConfig.Dir, env.target.Path)
	}
}

func TestShellValidationRejectsUnsupportedOptions(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	t.Setenv("SHELL", fakeShellFile(t))
	ctx := context.Background()
	cases := []CreateRequest{
		{WorktreeID: env.target.ID, Harness: ShellHarness, Kind: KindChat},
		{WorktreeID: env.target.ID, Harness: ShellHarness, ProviderID: "prv_test"},
		{WorktreeID: env.target.ID, Harness: ShellHarness, ApprovalMode: approval.ModeUnattended},
		{WorktreeID: env.target.ID, Harness: ShellHarness, ResumeToken: "cnv_1"},
		{WorktreeID: env.target.ID, Harness: ShellHarness, Cwd: "missing"},
	}
	for _, req := range cases {
		if _, err := env.service.Create(ctx, req); err == nil {
			t.Fatalf("shell create accepted %+v", req)
		}
	}
	if _, err := env.service.Create(ctx, CreateRequest{
		WorktreeID: env.target.ID, Harness: "claude", ProviderID: "prv_test", Cwd: "src",
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("agent session with cwd = %v, want ErrInvalidRequest", err)
	}
	if len(spawner.configs) != 0 {
		t.Fatalf("rejected requests spawned %d processes", len(spawner.configs))
	}
}

func TestShellRestartUsesStoredCwdAndResumeIsUnavailable(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	t.Setenv("SHELL", fakeShellFile(t))
	nested := filepath.Join(env.target.Path, "src", "ui")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	ctx := context.Background()
	created, err := env.service.Create(ctx, CreateRequest{
		WorktreeID: env.target.ID, Harness: ShellHarness, Cwd: "src/ui",
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := env.service.Stop(ctx, created.Session.ID); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if _, err := env.service.Resume(ctx, created.Session.ID); !errors.Is(err, ErrNotResumable) {
		t.Fatalf("Resume shell = %v, want ErrNotResumable", err)
	}
	restarted, err := env.service.Restart(ctx, created.Session.ID)
	if err != nil {
		t.Fatalf("Restart: %v", err)
	}
	if restarted.Session.Cwd != "src/ui" || restarted.Session.Title != "ui" ||
		restarted.Session.State != StateLive || restarted.Session.ResumeAvailable {
		t.Fatalf("restarted = %+v", restarted.Session)
	}
	if len(spawner.configs) != 2 {
		t.Fatalf("spawn count = %d, want 2", len(spawner.configs))
	}
	if spawner.configs[1].Dir != nested {
		t.Fatalf("restart Dir = %q, want %q", spawner.configs[1].Dir, nested)
	}

	if _, err := env.service.Stop(ctx, created.Session.ID); err != nil {
		t.Fatalf("Stop restarted: %v", err)
	}
	if err := os.RemoveAll(nested); err != nil {
		t.Fatalf("remove cwd: %v", err)
	}
	if _, err := env.service.Restart(ctx, created.Session.ID); err == nil {
		t.Fatal("restart succeeded after cwd was removed")
	}
	after, err := env.service.Get(ctx, created.Session.ID)
	if err != nil || after.State != StateExited {
		t.Fatalf("session after failed restart = %+v, %v", after, err)
	}
}

func TestShellNonZeroExitIsAQuietExit(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	t.Setenv("SHELL", fakeShellFile(t))
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: ShellHarness,
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	proc, _ := spawner.last()
	proc.exit(2)
	deadline := time.Now().Add(2 * time.Second)
	for {
		snapshot, err := env.service.Get(context.Background(), created.Session.ID)
		if err != nil {
			t.Fatal(err)
		}
		if snapshot.State == StateExited {
			if snapshot.ExitCode == nil || *snapshot.ExitCode != 2 || snapshot.Error != nil {
				t.Fatalf("snapshot = %+v", snapshot)
			}
			break
		}
		if snapshot.State == StateFailed {
			t.Fatalf("shell nonzero exit became failed: %+v", snapshot)
		}
		if time.Now().After(deadline) {
			t.Fatalf("shell exit not finalized: %+v", snapshot)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
