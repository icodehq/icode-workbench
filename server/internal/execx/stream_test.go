package execx

import (
	"bytes"
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestRunStreamEmitsChunks(t *testing.T) {
	var stdout, stderr bytes.Buffer
	res, err := newTestLocal(t).RunStream(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "emit", "hello", "oops"),
		Env:  helperEnvVars(),
	}, StreamHandlers{
		Stdout: func(p []byte) error { _, writeErr := stdout.Write(p); return writeErr },
		Stderr: func(p []byte) error { _, writeErr := stderr.Write(p); return writeErr },
	})
	if err != nil {
		t.Fatalf("RunStream: %v", err)
	}
	if stdout.String() != "hello" {
		t.Fatalf("stdout = %q, want %q", stdout.String(), "hello")
	}
	if stderr.String() != "oops" {
		t.Fatalf("stderr = %q, want %q", stderr.String(), "oops")
	}
	if res.ExitCode != 0 {
		t.Fatalf("ExitCode = %d, want 0", res.ExitCode)
	}
	if res.StderrTail != "oops" {
		t.Fatalf("StderrTail = %q, want %q", res.StderrTail, "oops")
	}
	if res.Duration <= 0 {
		t.Fatalf("Duration = %s, want > 0", res.Duration)
	}
}

func TestRunStreamNilHandlers(t *testing.T) {
	res, err := newTestLocal(t).RunStream(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgv(t, "emit", "hello", "oops"),
		Env:  helperEnvVars(),
	}, StreamHandlers{})
	if err != nil {
		t.Fatalf("RunStream: %v", err)
	}
	if res.ExitCode != 0 {
		t.Fatalf("ExitCode = %d, want 0", res.ExitCode)
	}
	if res.StderrTail != "oops" {
		t.Fatalf("StderrTail = %q, want the bounded tail even with nil handlers", res.StderrTail)
	}
}

func TestRunStreamHandlerErrorStopsProcess(t *testing.T) {
	sentinel := errors.New("stop streaming")
	start := time.Now()
	_, err := newTestLocal(t).RunStream(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgv(t, "flood", strconv.Itoa(64<<20)),
		Env:     helperEnvVars(),
		Timeout: 10 * time.Second,
	}, StreamHandlers{
		Stdout: func([]byte) error { return sentinel },
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("err = %v, want the handler error", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("handler error did not stop the writer promptly: %s", elapsed)
	}
}

func TestRunStreamHandlerPanicIsRecovered(t *testing.T) {
	start := time.Now()
	_, err := newTestLocal(t).RunStream(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgv(t, "flood", strconv.Itoa(64<<20)),
		Env:     helperEnvVars(),
		Timeout: 10 * time.Second,
	}, StreamHandlers{
		Stdout: func([]byte) error { panic("boom") },
	})
	if err == nil {
		t.Fatal("expected an error from the panicking handler")
	}
	if !errors.Is(err, ErrInternal) {
		t.Fatalf("errors.Is(err, ErrInternal) = false for %v", err)
	}
	if !strings.Contains(err.Error(), "stream handler panic") {
		t.Fatalf("err = %v, want a panic description", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("panic did not stop the writer promptly: %s", elapsed)
	}
}

func TestRunStreamTimeout(t *testing.T) {
	start := time.Now()
	_, err := newTestLocal(t).RunStream(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgv(t, "sleep", "30s"),
		Env:     helperEnvVars(),
		Timeout: 200 * time.Millisecond,
	}, StreamHandlers{})
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("stream timeout took %s", elapsed)
	}
}

func TestRunUnsetEnv(t *testing.T) {
	local, err := NewLocal(Options{BaseEnv: []string{"EXECX_TEST_VALUE=set", "KEEP=1"}})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	res, err := local.Run(context.Background(), Request{
		Dir:      t.TempDir(),
		Argv:     helperArgv(t, "env", "EXECX_TEST_VALUE"),
		Env:      helperEnvVars(),
		UnsetEnv: []string{"EXECX_TEST_VALUE"},
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "" {
		t.Fatalf("Stdout = %q; UnsetEnv did not remove the variable", res.Stdout)
	}
}

func TestRunUnsetEnvKeepsOthers(t *testing.T) {
	local, err := NewLocal(Options{BaseEnv: []string{"KEEP=1", "DROP=2"}})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	res, err := local.Run(context.Background(), Request{
		Dir:      t.TempDir(),
		Argv:     helperArgv(t, "env", "KEEP"),
		Env:      helperEnvVars(),
		UnsetEnv: []string{"DROP"},
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Stdout != "1" {
		t.Fatalf("Stdout = %q, want %q", res.Stdout, "1")
	}
}

func TestFakeStreamRecords(t *testing.T) {
	fake := &Fake{
		StreamHandler: func(context.Context, Request, StreamHandlers) (StreamResult, error) {
			return StreamResult{ExitCode: 0}, nil
		},
	}
	if _, err := fake.RunStream(context.Background(), Request{Dir: "/tmp", Argv: []string{"git"}}, StreamHandlers{}); err != nil {
		t.Fatalf("RunStream: %v", err)
	}
	if got := len(fake.Requests()); got != 1 {
		t.Fatalf("recorded %d requests, want 1", got)
	}
}
