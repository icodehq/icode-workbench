//go:build windows

package execx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRunCmdShim(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "dir with space")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, ext := range []string{".cmd", ".bat"} {
		t.Run(ext, func(t *testing.T) {
			shim := filepath.Join(dir, "prog"+ext)
			body := "@echo off\r\necho from-shim\r\nexit 7\r\n"
			if err := os.WriteFile(shim, []byte(body), 0o644); err != nil {
				t.Fatal(err)
			}
			res, err := newTestLocal(t).Run(context.Background(), Request{
				Dir:  dir,
				Argv: []string{shim, "--flag", "value with space"},
			})
			if err != nil {
				t.Fatalf("Run: %v", err)
			}
			if res.ExitCode != 7 {
				t.Fatalf("ExitCode = %d, want 7", res.ExitCode)
			}
			if !strings.Contains(res.Stdout, "from-shim") {
				t.Fatalf("Stdout = %q, want it to contain %q", res.Stdout, "from-shim")
			}
		})
	}
}

func TestRunResolvesPathExt(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "mytool.cmd"), []byte("@echo off\r\nexit 4\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  dir,
		Argv: []string{"mytool"},
		Env:  map[string]string{"PATH": bin},
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.ExitCode != 4 {
		t.Fatalf("ExitCode = %d, want 4", res.ExitCode)
	}
}

func TestRunSkipsZeroByteStub(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	// An App Execution Alias stub: zero bytes, named like the real tool.
	if err := os.WriteFile(filepath.Join(bin, "stub.exe"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "stub.cmd"), []byte("@echo off\r\nexit 5\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  dir,
		Argv: []string{"stub"},
		Env:  map[string]string{"PATH": bin},
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.ExitCode != 5 {
		t.Fatalf("ExitCode = %d, want 5 (the zero-byte stub must be skipped)", res.ExitCode)
	}
}

func TestRunZeroByteOnlyFails(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "only.exe"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  dir,
		Argv: []string{"only"},
		Env:  map[string]string{"PATH": bin},
	})
	if !errors.Is(err, ErrStart) {
		t.Fatalf("err = %v, want ErrStart", err)
	}
}

func TestRunWindowsEnvCaseInsensitive(t *testing.T) {
	env := helperEnvVars()
	env["execx_test_value"] = "lower"
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "env", "EXECX_TEST_VALUE"),
		Env:  env,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "lower" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "lower")
	}
}

func TestRunKillsProcessTree(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "survived.txt")
	start := time.Now()
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgv(t, "spawn", marker),
		Env:     helperEnvVars(),
		Timeout: 300 * time.Millisecond,
	})
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("taskkill /T did not release the output pipe promptly: %s", elapsed)
	}
	// The grandchild writes the marker one second after it starts; if
	// taskkill did not kill the tree, it will still be running.
	time.Sleep(1500 * time.Millisecond)
	if _, statErr := os.Stat(marker); statErr == nil {
		t.Fatal("grandchild survived taskkill /T")
	}
}

func TestNewCommandWindowsFlags(t *testing.T) {
	cmd := newCommand(`C:\Windows\System32\cmd.exe`, []string{"cmd.exe"}, nil, `C:\`)
	if cmd.SysProcAttr == nil {
		t.Fatal("SysProcAttr is nil")
	}
	if !cmd.SysProcAttr.HideWindow {
		t.Error("HideWindow is not set")
	}
	if cmd.SysProcAttr.CreationFlags&createNoWindow == 0 {
		t.Error("CREATE_NO_WINDOW is not set")
	}
	if cmd.SysProcAttr.CmdLine != "" {
		t.Errorf("a direct executable must not set a raw command line, got %q", cmd.SysProcAttr.CmdLine)
	}
}

func TestNewCommandWindowsShim(t *testing.T) {
	env := []string{`ComSpec=C:\Windows\system32\cmd.exe`}
	cmd := newCommand(`C:\tools\a b\prog.cmd`, []string{`C:\tools\a b\prog.cmd`, "x"}, env, `C:\`)
	if cmd.Path != `C:\Windows\system32\cmd.exe` {
		t.Fatalf("Path = %q, want the command interpreter", cmd.Path)
	}
	want := `C:\Windows\system32\cmd.exe /d /s /c ""C:\tools\a b\prog.cmd" x"`
	if cmd.SysProcAttr.CmdLine != want {
		t.Fatalf("CmdLine = %q, want %q", cmd.SysProcAttr.CmdLine, want)
	}
}
