//go:build windows

package harness

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func writeWindowsCmd(t *testing.T, dir, name, body string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatalf("WriteFile(%s): %v", name, err)
	}
	return path
}

func windowsEnv(t *testing.T, dir string) []string {
	t.Helper()
	return execx.MergeEnv(os.Environ(), map[string]string{
		"PATH":    dir + ";" + os.Getenv("PATH"),
		"PATHEXT": ".COM;.EXE;.BAT;.CMD",
	})
}

func withoutEnv(env []string, key string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name, _, ok := strings.Cut(entry, "=")
		if ok && strings.EqualFold(name, key) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

func newWindowsDetector(t *testing.T, env []string, timeout time.Duration) *Detector {
	t.Helper()
	runner, err := execx.NewLocal(execx.Options{BaseEnv: env})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	return newDetector(env, t.TempDir(), "windows", execx.ResolveExecutable, runner, timeout)
}

func TestWindowsDetectRealCmdShim(t *testing.T) {
	dir := t.TempDir()
	writeWindowsCmd(t, dir, "fake-agent.cmd", "@echo off\r\necho fake-agent 1.2.3\r\n")
	detector := newWindowsDetector(t, windowsEnv(t, dir), 5*time.Second)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake-agent", LaunchArgs: []string{"--go"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available {
		t.Fatalf("detection = %+v, want available", det)
	}
	if det.Version != "1.2.3" {
		t.Errorf("Version = %q, want 1.2.3", det.Version)
	}
	if len(det.Argv) == 0 || !strings.HasSuffix(strings.ToLower(det.Argv[0]), ".cmd") {
		t.Errorf("Argv[0] = %q, want a .cmd shim", det.Argv)
	}
	if len(det.Argv) != 2 || det.Argv[1] != "--go" {
		t.Errorf("Argv = %v, want shim + --go", det.Argv)
	}
}

func TestWindowsDetectRealVersionOnStderr(t *testing.T) {
	dir := t.TempDir()
	writeWindowsCmd(t, dir, "fake-agent.cmd", "@echo off\r\necho fake-agent 2.3.4 1>&2\r\n")
	detector := newWindowsDetector(t, windowsEnv(t, dir), 5*time.Second)

	det, err := detector.Detect(context.Background(), Definition{ID: "fake", Label: "Fake", Executable: "fake-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || det.Version != "2.3.4" {
		t.Fatalf("detection = %+v, want available 2.3.4", det)
	}
}

func TestWindowsDetectRealIncompatible(t *testing.T) {
	dir := t.TempDir()
	writeWindowsCmd(t, dir, "broken-agent.cmd", "@echo off\r\necho exec format error 1>&2\r\nexit /b 1\r\n")
	detector := newWindowsDetector(t, windowsEnv(t, dir), 5*time.Second)

	det, err := detector.Detect(context.Background(), Definition{ID: "broken", Label: "Broken", Executable: "broken-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonIncompatibleInstallation {
		t.Fatalf("detection = %+v, want unavailable/incompatible_installation", det)
	}
}

func TestWindowsDetectRealStoreAliasSkipped(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "fake-agent.exe"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	writeWindowsCmd(t, dir, "fake-agent.cmd", "@echo off\r\necho fake-agent 3.4.5\r\n")
	detector := newWindowsDetector(t, windowsEnv(t, dir), 5*time.Second)

	det, err := detector.Detect(context.Background(), Definition{ID: "fake", Label: "Fake", Executable: "fake-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available {
		t.Fatalf("detection = %+v, want available via .cmd", det)
	}
	if len(det.Argv) == 0 || !strings.HasSuffix(strings.ToLower(det.Argv[0]), ".cmd") {
		t.Errorf("Argv[0] = %q, want the .cmd shim", det.Argv)
	}
}

func TestWindowsDetectRealMissing(t *testing.T) {
	dir := t.TempDir()
	detector := newWindowsDetector(t, windowsEnv(t, dir), 5*time.Second)
	det, err := detector.Detect(context.Background(), Definition{
		ID: "missing", Label: "Missing", Executable: "definitely-missing-agent-xyz",
	})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
}

func TestWindowsShellDoesNotProbe(t *testing.T) {
	dir := t.TempDir()
	env := withoutEnv(windowsEnv(t, dir), "SHELL")
	fake := fakeRunner(execx.StreamResult{}, nil, "", "")
	detector := newDetector(env, t.TempDir(), "windows", execx.ResolveExecutable, fake, time.Second)

	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || len(det.Argv) != 1 {
		t.Fatalf("detection = %+v, want available shell", det)
	}
	if len(fake.Requests()) != 0 {
		t.Errorf("Windows shell must not probe: %+v", fake.Requests())
	}
}

func TestWindowsDetectRealTimeout(t *testing.T) {
	dir := t.TempDir()
	writeWindowsCmd(t, dir, "slow-agent.cmd", "@echo off\r\nping -n 10 127.0.0.1 >nul\r\n")
	detector := newWindowsDetector(t, windowsEnv(t, dir), 300*time.Millisecond)
	det, err := detector.Detect(context.Background(), Definition{ID: "slow", Label: "Slow", Executable: "slow-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonTimeout {
		t.Fatalf("detection = %+v, want detection_failed/timeout", det)
	}
}
