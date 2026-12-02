package ptyx

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

const ptyxHelperEnv = "PTYX_HELPER"

// TestPtyxHelper is not a real test. The test binary re-executes itself with
// PTYX_HELPER=1 to act as the child process under test; the mode is the first
// argument after "--".
func TestPtyxHelper(t *testing.T) {
	if os.Getenv(ptyxHelperEnv) != "1" {
		t.Skip("helper process")
	}
	args := helperArgs()
	if len(args) == 0 {
		os.Exit(2)
	}
	switch args[0] {
	case "echo":
		scanner := bufio.NewScanner(os.Stdin)
		for scanner.Scan() {
			fmt.Fprintf(os.Stdout, "got:%s\n", scanner.Text())
		}
		os.Exit(0)
	case "exit":
		if len(args) < 2 {
			os.Exit(2)
		}
		code, err := strconv.Atoi(args[1])
		if err != nil {
			os.Exit(2)
		}
		os.Exit(code)
	case "sleep":
		if len(args) < 2 {
			os.Exit(2)
		}
		duration, err := time.ParseDuration(args[1])
		if err != nil {
			os.Exit(2)
		}
		time.Sleep(duration)
		os.Exit(0)
	case "final":
		if len(args) < 2 {
			os.Exit(2)
		}
		fmt.Fprint(os.Stdout, args[1])
		os.Exit(0)
	case "env":
		if len(args) < 2 {
			os.Exit(2)
		}
		fmt.Fprint(os.Stdout, os.Getenv(args[1]))
		os.Exit(0)
	case "pwd":
		wd, err := os.Getwd()
		if err != nil {
			os.Exit(2)
		}
		fmt.Fprint(os.Stdout, wd)
		os.Exit(0)
	case "size":
		// Print the console size once per input line so a test can trigger a
		// read, resize, and trigger another.
		scanner := bufio.NewScanner(os.Stdin)
		for scanner.Scan() {
			cols, rows := consoleSize()
			fmt.Fprintf(os.Stdout, "%d %d\n", cols, rows)
		}
		os.Exit(0)
	case "spawn":
		if len(args) < 2 {
			os.Exit(2)
		}
		marker := args[1]
		child := exec.Command(os.Args[0], "-test.run=^TestPtyxHelper$", "--", "delayedmarker", marker)
		child.Env = append(os.Environ(), ptyxHelperEnv+"=1")
		child.Stdout = os.Stdout
		child.Stderr = os.Stderr
		if err := child.Start(); err != nil {
			os.Exit(2)
		}
		fmt.Fprintf(os.Stdout, "child=%d\n", child.Process.Pid)
		time.Sleep(60 * time.Second)
		os.Exit(0)
	case "delayedmarker":
		if len(args) < 2 {
			os.Exit(2)
		}
		time.Sleep(time.Second)
		if err := os.WriteFile(args[1], []byte("survived"), 0o644); err != nil {
			os.Exit(2)
		}
		time.Sleep(60 * time.Second)
		os.Exit(0)
	case "flood":
		if len(args) < 2 {
			os.Exit(2)
		}
		n, err := strconv.Atoi(args[1])
		if err != nil {
			os.Exit(2)
		}
		chunk := []byte(strings.Repeat("a", 4096))
		for n > 0 {
			size := n
			if size > len(chunk) {
				size = len(chunk)
			}
			if _, err := os.Stdout.Write(chunk[:size]); err != nil {
				os.Exit(3)
			}
			n -= size
		}
		os.Exit(0)
	default:
		os.Exit(2)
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
	argv := []string{exe, "-test.run=^TestPtyxHelper$", "--", mode}
	return append(argv, args...)
}

func helperEnv(extra ...string) []string {
	env := append(os.Environ(), ptyxHelperEnv+"=1")
	return append(env, extra...)
}

type readChunk struct {
	data []byte
	err  error
}

// streamStart starts the only reader of r. ptyx processes are single-reader,
// so each test starts exactly one.
func streamStart(r io.Reader) <-chan readChunk {
	ch := make(chan readChunk, 64)
	go func() {
		defer close(ch)
		buf := make([]byte, 4096)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				ch <- readChunk{data: append([]byte(nil), buf[:n]...)}
			}
			if err != nil {
				ch <- readChunk{err: err}
				return
			}
		}
	}()
	return ch
}

func readUntil(t *testing.T, ch <-chan readChunk, substr string, timeout time.Duration) string {
	t.Helper()
	var out strings.Builder
	deadline := time.After(timeout)
	for {
		select {
		case chunk, ok := <-ch:
			if !ok {
				t.Fatalf("stream closed before %q; output=%q", substr, out.String())
			}
			if len(chunk.data) > 0 {
				out.Write(chunk.data)
			}
			if chunk.err != nil {
				t.Fatalf("read error before %q: %v; output=%q", substr, chunk.err, out.String())
			}
			if strings.Contains(out.String(), substr) {
				return out.String()
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %q; output=%q", substr, out.String())
		}
	}
}

func readAll(t *testing.T, ch <-chan readChunk, timeout time.Duration) string {
	t.Helper()
	var out strings.Builder
	deadline := time.After(timeout)
	for {
		select {
		case chunk, ok := <-ch:
			if !ok {
				return out.String()
			}
			out.Write(chunk.data)
		case <-deadline:
			t.Fatalf("timed out reading to EOF; output=%q", out.String())
		}
	}
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("condition not met within timeout")
}

func nextEvent(t *testing.T, ch <-chan Event, timeout time.Duration) (Event, bool) {
	t.Helper()
	select {
	case event, ok := <-ch:
		return event, ok
	case <-time.After(timeout):
		t.Fatal("timed out waiting for an event")
		return Event{}, false
	}
}

func waitBuffered(t *testing.T, s *Session, want int) {
	t.Helper()
	waitFor(t, 2*time.Second, func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.ring.size >= want
	})
}
