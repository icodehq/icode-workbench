//go:build linux || darwin

package ptyx

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func startHelperProcess(t *testing.T, cols, rows uint16, mode string, args ...string) Process {
	t.Helper()
	proc, err := Start(Config{
		Argv: helperArgv(t, mode, args...),
		Dir:  t.TempDir(),
		Env:  helperEnv(),
		Cols: cols,
		Rows: rows,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = proc.Close() })
	return proc
}

func TestStartEcho(t *testing.T) {
	proc := startHelperProcess(t, 100, 30, "echo")
	ch := streamStart(proc)
	if _, err := proc.Write([]byte("hello\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	readUntil(t, ch, "got:hello", 5*time.Second)
}

func TestStartExitCode(t *testing.T) {
	proc := startHelperProcess(t, 80, 24, "exit", "7")
	select {
	case <-proc.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("process did not exit")
	}
	status := proc.ExitStatus()
	if status.Code != 7 {
		t.Fatalf("Code = %d, want 7", status.Code)
	}
	if status.Requested {
		t.Fatal("natural exit was marked as requested")
	}
	if status.Signal != nil {
		t.Fatalf("Signal = %v, want nil", status.Signal)
	}
}

func TestStartSignal(t *testing.T) {
	proc := startHelperProcess(t, 80, 24, "sleep", "60s")
	if err := proc.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	status := proc.ExitStatus()
	if !status.Requested {
		t.Fatalf("Requested = false, status = %+v", status)
	}
	if status.Signal == nil {
		t.Fatalf("Signal = nil, status = %+v", status)
	}
	if status.Code != -1 {
		t.Fatalf("Code = %d, want -1 for a signalled process", status.Code)
	}
}

func TestStartResize(t *testing.T) {
	proc := startHelperProcess(t, 100, 30, "size")
	ch := streamStart(proc)
	if _, err := proc.Write([]byte("\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	readUntil(t, ch, "100 30", 5*time.Second)

	if err := proc.Resize(120, 40); err != nil {
		t.Fatalf("Resize: %v", err)
	}
	if _, err := proc.Write([]byte("\n")); err != nil {
		t.Fatalf("Write after resize: %v", err)
	}
	readUntil(t, ch, "120 40", 5*time.Second)
}

func TestStartUTF8(t *testing.T) {
	proc := startHelperProcess(t, 80, 24, "echo")
	ch := streamStart(proc)
	if _, err := proc.Write([]byte("héllo 你\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	readUntil(t, ch, "got:héllo 你", 5*time.Second)
}

func TestStartFinalOutputBeforeEOF(t *testing.T) {
	proc := startHelperProcess(t, 80, 24, "final", "bye-final")
	ch := streamStart(proc)
	out := readAll(t, ch, 5*time.Second)
	if !strings.Contains(out, "bye-final") {
		t.Fatalf("final output missing; got %q", out)
	}
	select {
	case <-proc.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("process did not reap")
	}
	if status := proc.ExitStatus(); status.Code != 0 {
		t.Fatalf("Code = %d, want 0", status.Code)
	}
}

func TestStartBareName(t *testing.T) {
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	data, err := os.ReadFile(exe)
	if err != nil {
		t.Fatalf("read test binary: %v", err)
	}
	target := filepath.Join(dir, "ptyxhelper")
	if err := os.WriteFile(target, data, 0o755); err != nil {
		t.Fatalf("write helper: %v", err)
	}

	argv := []string{"ptyxhelper", "-test.run=^TestPtyxHelper$", "--", "final", "via-path"}
	proc, err := Start(Config{
		Argv: argv,
		Dir:  dir,
		Env:  helperEnv("PATH=" + dir),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Start by bare name: %v", err)
	}
	t.Cleanup(func() { _ = proc.Close() })
	ch := streamStart(proc)
	out := readAll(t, ch, 5*time.Second)
	if !strings.Contains(out, "via-path") {
		t.Fatalf("output = %q, want via-path", out)
	}
}

func TestStartEnvAndDir(t *testing.T) {
	dir := t.TempDir()
	proc, err := Start(Config{
		Argv: helperArgv(t, "env", "PTYX_VALUE"),
		Dir:  dir,
		Env:  helperEnv("PTYX_VALUE=set"),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	ch := streamStart(proc)
	if out := readAll(t, ch, 5*time.Second); !strings.Contains(out, "set") {
		t.Fatalf("env output = %q, want set", out)
	}
	_ = proc.Close()

	proc, err = Start(Config{
		Argv: helperArgv(t, "pwd"),
		Dir:  dir,
		Env:  helperEnv(),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Start pwd: %v", err)
	}
	ch = streamStart(proc)
	out := readAll(t, ch, 5*time.Second)
	got, err := filepath.EvalSymlinks(strings.TrimSpace(out))
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", out, err)
	}
	want, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", dir, err)
	}
	if got != want {
		t.Fatalf("pwd = %q, want %q", got, want)
	}
	_ = proc.Close()
}

func TestStartMissingCommand(t *testing.T) {
	_, err := Start(Config{
		Argv: []string{"ptyx-definitely-not-a-real-program"},
		Dir:  t.TempDir(),
		Env:  []string{"PATH=" + t.TempDir()},
	})
	var startErr *StartError
	if !errors.As(err, &startErr) {
		t.Fatalf("err = %v, want *StartError", err)
	}
}

func TestStartInvalidConfig(t *testing.T) {
	_, err := Start(Config{Argv: []string{"sh"}, Dir: "relative"})
	if !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("err = %v, want ErrInvalidConfig", err)
	}
}

func TestStartTreeKill(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "marker")
	proc := startHelperProcess(t, 80, 24, "spawn", marker)
	ch := streamStart(proc)
	readUntil(t, ch, "child=", 5*time.Second)

	if err := proc.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	time.Sleep(1500 * time.Millisecond)
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("grandchild survived the tree kill (marker err = %v)", err)
	}
}
