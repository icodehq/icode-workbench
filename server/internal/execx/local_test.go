package execx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const helperEnvVar = "EXECX_HELPER"

// TestExecxHelper is not a real test. When the test binary is started with
// EXECX_HELPER=1 it becomes the child process the integration tests run; the
// mode is the first argument after "--".
func TestExecxHelper(t *testing.T) {
	if os.Getenv(helperEnvVar) != "1" {
		t.Skip("helper process")
	}
	args := helperArgs()
	if len(args) == 0 {
		os.Exit(2)
	}
	switch args[0] {
	case "emit":
		if len(args) < 2 {
			os.Exit(2)
		}
		fmt.Fprint(os.Stdout, args[1])
		if len(args) > 2 {
			fmt.Fprint(os.Stderr, args[2])
		}
	case "exit":
		if len(args) < 2 {
			os.Exit(2)
		}
		code, err := strconv.Atoi(args[1])
		if err != nil {
			os.Exit(2)
		}
		os.Exit(code)
	case "cat":
		if _, err := io.Copy(os.Stdout, os.Stdin); err != nil {
			os.Exit(3)
		}
	case "env":
		if len(args) < 2 {
			os.Exit(2)
		}
		fmt.Fprint(os.Stdout, os.Getenv(args[1]))
	case "pwd":
		wd, err := os.Getwd()
		if err != nil {
			os.Exit(2)
		}
		fmt.Fprint(os.Stdout, wd)
	case "sleep":
		if len(args) < 2 {
			os.Exit(2)
		}
		duration, err := time.ParseDuration(args[1])
		if err != nil {
			os.Exit(2)
		}
		time.Sleep(duration)
	case "flood":
		if len(args) < 2 {
			os.Exit(2)
		}
		n, err := strconv.Atoi(args[1])
		if err != nil {
			os.Exit(2)
		}
		writeFlood(os.Stdout, n)
	case "stderrflood":
		if len(args) < 2 {
			os.Exit(2)
		}
		n, err := strconv.Atoi(args[1])
		if err != nil {
			os.Exit(2)
		}
		writeFlood(os.Stderr, n)
	case "spawn":
		// Start a grandchild that writes a marker one second from now while
		// holding the inherited stdout pipe, then wait to be killed.
		if len(args) < 2 {
			os.Exit(2)
		}
		marker := args[1]
		child := exec.Command(os.Args[0], "-test.run=^TestExecxHelper$", "--", "delayedmarker", marker)
		child.Env = append(os.Environ(), helperEnvVar+"=1")
		child.Stdout = os.Stdout
		child.Stderr = os.Stderr
		if err := child.Start(); err != nil {
			os.Exit(2)
		}
		fmt.Fprintf(os.Stdout, "child=%d\n", child.Process.Pid)
		time.Sleep(60 * time.Second)
	case "delayedmarker":
		if len(args) < 2 {
			os.Exit(2)
		}
		time.Sleep(time.Second)
		if err := os.WriteFile(args[1], []byte("survived"), 0o644); err != nil {
			os.Exit(2)
		}
		time.Sleep(60 * time.Second)
	default:
		os.Exit(2)
	}
	os.Exit(0)
}

func writeFlood(w io.Writer, n int) {
	chunk := bytes.Repeat([]byte("a"), 4096)
	for n > 0 {
		size := n
		if size > len(chunk) {
			size = len(chunk)
		}
		if _, err := w.Write(chunk[:size]); err != nil {
			os.Exit(3)
		}
		n -= size
	}
}

func helperArgs() []string {
	for i, arg := range os.Args {
		if arg == "--" {
			return os.Args[i+1:]
		}
	}
	return nil
}

func helperArgv(t *testing.T, mode string, args ...string) []string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	argv := []string{exe, "-test.run=^TestExecxHelper$", "--", mode}
	return append(argv, args...)
}

func helperEnvVars() map[string]string {
	return map[string]string{helperEnvVar: "1"}
}

func newTestLocal(t *testing.T) *Local {
	t.Helper()
	local, err := NewLocal(Options{})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	return local
}

func TestRunCapturesOutput(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "emit", "hello", "oops"),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "hello" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "hello")
	}
	if res.StderrTail != "oops" {
		t.Fatalf("StderrTail = %q, want %q", res.StderrTail, "oops")
	}
	if res.ExitCode != 0 {
		t.Fatalf("ExitCode = %d, want 0", res.ExitCode)
	}
	if res.Signal != nil {
		t.Fatalf("Signal = %v, want nil", res.Signal)
	}
	if res.Truncated {
		t.Fatal("Truncated = true for a small output")
	}
	if res.Duration <= 0 {
		t.Fatalf("Duration = %s, want > 0", res.Duration)
	}
}

func TestRunNonZeroExitIsNotAnError(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "exit", "7"),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("non-zero exit must be a Result, got error: %v", err)
	}
	if res.ExitCode != 7 {
		t.Fatalf("ExitCode = %d, want 7", res.ExitCode)
	}
}

func TestRunHonorsDir(t *testing.T) {
	dir := t.TempDir()
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  dir,
		Argv: helperArgv(t, "pwd"),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	got, err := filepath.EvalSymlinks(strings.TrimSpace(res.Stdout))
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", res.Stdout, err)
	}
	want, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", dir, err)
	}
	if got != want {
		t.Fatalf("child working directory = %q, want %q", got, want)
	}
}

func TestRunEnvOverrides(t *testing.T) {
	env := helperEnvVars()
	env["EXECX_TEST_VALUE"] = "yes"
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "env", "EXECX_TEST_VALUE"),
		Env:  env,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "yes" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "yes")
	}
}

func TestRunUsesConfiguredBaseEnv(t *testing.T) {
	local, err := NewLocal(Options{BaseEnv: []string{"EXECX_TEST_VALUE=base"}})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	res, err := local.Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "env", "EXECX_TEST_VALUE"),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "base" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "base")
	}
}

func TestRunStdin(t *testing.T) {
	payload := strings.Repeat("abcdefgh", 128*1024) // 1 MiB
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:          t.TempDir(),
		Argv:         helperArgv(t, "cat"),
		Env:          helperEnvVars(),
		Stdin:        []byte(payload),
		StdoutBudget: int64(len(payload)) + 1,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != payload {
		t.Fatalf("Stdout length = %d, want %d", len(res.Stdout), len(payload))
	}
}

func TestRunStdinNotRead(t *testing.T) {
	start := time.Now()
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:   t.TempDir(),
		Argv:  helperArgv(t, "exit", "0"),
		Env:   helperEnvVars(),
		Stdin: bytes.Repeat([]byte("x"), 4<<20),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.ExitCode != 0 {
		t.Fatalf("ExitCode = %d, want 0", res.ExitCode)
	}
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("stdin copy blocked for %s after the child exited", elapsed)
	}
}

func TestRunTimeout(t *testing.T) {
	start := time.Now()
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgv(t, "sleep", "30s"),
		Env:     helperEnvVars(),
		Timeout: 200 * time.Millisecond,
	})
	var timeoutErr *TimeoutError
	if !errors.As(err, &timeoutErr) {
		t.Fatalf("err = %v, want *TimeoutError", err)
	}
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("errors.Is(err, ErrTimeout) = false for %v", err)
	}
	if errors.Is(err, context.Canceled) {
		t.Fatalf("timeout must not classify as cancellation: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("timeout took %s", elapsed)
	}
}

func TestRunCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	stop := time.AfterFunc(150*time.Millisecond, cancel)
	defer stop.Stop()
	defer cancel()

	_, err := newTestLocal(t).Run(ctx, Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "sleep", "30s"),
		Env:  helperEnvVars(),
	})
	var canceledErr *CanceledError
	if !errors.As(err, &canceledErr) {
		t.Fatalf("err = %v, want *CanceledError", err)
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("errors.Is(err, context.Canceled) = false for %v", err)
	}
	if !errors.Is(err, ErrCanceled) {
		t.Fatalf("errors.Is(err, ErrCanceled) = false for %v", err)
	}
}

func TestRunContextDeadlineIsTimeout(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()

	_, err := newTestLocal(t).Run(ctx, Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "sleep", "30s"),
		Env:  helperEnvVars(),
	})
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err must unwrap to context.DeadlineExceeded: %v", err)
	}
}

func TestRunCanceledBeforeStart(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := newTestLocal(t).Run(ctx, Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "exit", "0"),
	})
	if !errors.Is(err, ErrCanceled) {
		t.Fatalf("err = %v, want ErrCanceled", err)
	}
}

func TestRunInvalidRequestReturnsTypedError(t *testing.T) {
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  "relative",
		Argv: []string{"echo"},
	})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("err = %v, want ErrInvalidRequest", err)
	}
}

func TestRunStartFailure(t *testing.T) {
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: []string{"execx-definitely-not-a-real-program"},
	})
	var startErr *StartError
	if !errors.As(err, &startErr) {
		t.Fatalf("err = %v, want *StartError", err)
	}
	if !errors.Is(err, ErrStart) {
		t.Fatalf("errors.Is(err, ErrStart) = false for %v", err)
	}
}

func TestRunExplicitMissingPath(t *testing.T) {
	dir := t.TempDir()
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  dir,
		Argv: []string{filepath.Join(dir, "missing")},
	})
	if !errors.Is(err, ErrStart) {
		t.Fatalf("err = %v, want ErrStart", err)
	}
}

func TestRunStdoutTruncation(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:          t.TempDir(),
		Argv:         helperArgv(t, "emit", "abcdef", ""),
		Env:          helperEnvVars(),
		StdoutBudget: 4,
	})
	if err != nil {
		t.Fatalf("truncation must not be an error: %v", err)
	}
	if !res.Truncated {
		t.Fatal("Truncated = false")
	}
	if res.TruncationReason != TruncationStdout {
		t.Fatalf("TruncationReason = %q, want %q", res.TruncationReason, TruncationStdout)
	}
	if res.Stdout != "abcd" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "abcd")
	}
}

func TestRunStdoutTruncationIsUTF8Safe(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:          t.TempDir(),
		Argv:         helperArgv(t, "emit", "aé", ""),
		Env:          helperEnvVars(),
		StdoutBudget: 2,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !res.Truncated {
		t.Fatal("Truncated = false")
	}
	if res.Stdout != "a" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "a")
	}
}

func TestRunStderrTail(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:          t.TempDir(),
		Argv:         helperArgv(t, "stderrflood", "10000"),
		Env:          helperEnvVars(),
		StderrBudget: 8,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.StderrTail != strings.Repeat("a", 8) {
		t.Fatalf("StderrTail = %q, want 8 trailing bytes", res.StderrTail)
	}
}

func TestRunOverflowKillsTheWriter(t *testing.T) {
	start := time.Now()
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:          t.TempDir(),
		Argv:         helperArgv(t, "flood", strconv.Itoa(64<<20)),
		Env:          helperEnvVars(),
		StdoutBudget: 4096,
		Timeout:      10 * time.Second,
	})
	if err != nil {
		t.Fatalf("truncation must not be an error: %v", err)
	}
	if !res.Truncated {
		t.Fatal("Truncated = false")
	}
	if int64(len(res.Stdout)) > 4096 {
		t.Fatalf("Stdout length = %d, budget was 4096", len(res.Stdout))
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("overflow kill took %s", elapsed)
	}
}

func TestRunUsesDefaultBudgets(t *testing.T) {
	local, err := NewLocal(Options{DefaultStdoutBudget: 3})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	res, err := local.Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "emit", "abcdef", ""),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "abc" || !res.Truncated {
		t.Fatalf("Stdout = %q, Truncated = %v; want %q, true", res.Stdout, res.Truncated, "abc")
	}
}

func TestRunUsesDefaultTimeout(t *testing.T) {
	local, err := NewLocal(Options{DefaultTimeout: 200 * time.Millisecond})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	start := time.Now()
	_, err = local.Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "sleep", "30s"),
		Env:  helperEnvVars(),
	})
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("default timeout took %s", elapsed)
	}
}
