//go:build windows

package ptyx

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func startWindowsHelper(t *testing.T, cols, rows uint16, mode string, args ...string) Process {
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
	proc := startWindowsHelper(t, 100, 30, "echo")
	ch := streamStart(proc)
	if _, err := proc.Write([]byte("hello\r")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	readUntil(t, ch, "got:hello", 10*time.Second)
}

func TestStartExitCode(t *testing.T) {
	proc := startWindowsHelper(t, 80, 24, "exit", "7")
	select {
	case <-proc.Done():
	case <-time.After(10 * time.Second):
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
		t.Fatalf("Signal = %v, want nil on Windows", status.Signal)
	}
}

func TestStartRequestedClose(t *testing.T) {
	proc := startWindowsHelper(t, 80, 24, "sleep", "60s")
	if err := proc.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	status := proc.ExitStatus()
	if !status.Requested {
		t.Fatalf("Requested = false, status = %+v", status)
	}
}

func TestStartResize(t *testing.T) {
	proc := startWindowsHelper(t, 100, 30, "size")
	ch := streamStart(proc)
	if _, err := proc.Write([]byte("\r")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	readUntil(t, ch, "100 30", 10*time.Second)

	if err := proc.Resize(120, 40); err != nil {
		t.Fatalf("Resize: %v", err)
	}
	if _, err := proc.Write([]byte("\r")); err != nil {
		t.Fatalf("Write after resize: %v", err)
	}
	readUntil(t, ch, "120 40", 10*time.Second)
}

// TestStartFinalOutputDrain closes the pseudo console only after the child
// exits and drains first; the final bytes must survive.
func TestStartFinalOutputDrain(t *testing.T) {
	proc := startWindowsHelper(t, 80, 24, "final", "drain-marker")
	ch := streamStart(proc)
	select {
	case <-proc.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("process did not exit")
	}
	time.Sleep(exitDrain)
	if drain, ok := proc.(drainable); ok {
		_ = drain.closeConsole()
	}
	out := readAll(t, ch, 10*time.Second)
	if !strings.Contains(out, "drain-marker") {
		t.Fatalf("final output missing; got %q", out)
	}
}

func TestStartCmdShim(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "with space")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	script := "@echo off\r\necho got:%*\r\n"
	if err := os.WriteFile(filepath.Join(dir, "emitargs.cmd"), []byte(script), 0o644); err != nil {
		t.Fatalf("write shim: %v", err)
	}

	proc, err := Start(Config{
		Argv: []string{"emitargs", "hello world"},
		Dir:  dir,
		Env:  helperEnv("PATH=" + dir),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Start shim: %v", err)
	}
	t.Cleanup(func() { _ = proc.Close() })
	ch := streamStart(proc)
	out := readUntil(t, ch, "hello world", 10*time.Second)
	if !strings.Contains(out, "got:") {
		t.Fatalf("shim output = %q, want got:", out)
	}
}

func TestStartSkipsZeroByteStub(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "stub.exe"), nil, 0o644); err != nil {
		t.Fatalf("write stub: %v", err)
	}
	script := "@echo off\r\necho stub-ok\r\n"
	if err := os.WriteFile(filepath.Join(dir, "stub.cmd"), []byte(script), 0o644); err != nil {
		t.Fatalf("write shim: %v", err)
	}

	proc, err := Start(Config{
		Argv: []string{"stub"},
		Dir:  dir,
		Env:  helperEnv("PATH="+dir, "PATHEXT=.COM;.EXE;.BAT;.CMD"),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = proc.Close() })
	ch := streamStart(proc)
	readUntil(t, ch, "stub-ok", 10*time.Second)
}

func TestStartRejectsPS1Only(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "only.ps1"), []byte("Write-Output nope"), 0o644); err != nil {
		t.Fatalf("write ps1: %v", err)
	}
	_, err := Start(Config{
		Argv: []string{"only"},
		Dir:  dir,
		Env:  helperEnv("PATH="+dir, "PATHEXT=.PS1;.EXE"),
	})
	var startErr *StartError
	if !errors.As(err, &startErr) {
		t.Fatalf("err = %v, want *StartError", err)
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
	if err := os.WriteFile(filepath.Join(dir, "ptyxhelper.exe"), data, 0o755); err != nil {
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
	select {
	case <-proc.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("process did not exit")
	}
	time.Sleep(exitDrain)
	if drain, ok := proc.(drainable); ok {
		_ = drain.closeConsole()
	}
	out := readAll(t, ch, 10*time.Second)
	if !strings.Contains(out, "via-path") {
		t.Fatalf("output = %q, want via-path", out)
	}
}

func TestStartTreeKill(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "marker")
	proc := startWindowsHelper(t, 80, 24, "spawn", marker)
	ch := streamStart(proc)
	readUntil(t, ch, "child=", 10*time.Second)

	if err := proc.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	time.Sleep(1500 * time.Millisecond)
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("grandchild survived the tree kill (marker err = %v)", err)
	}
}
