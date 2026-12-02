//go:build !windows

package execx

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestExecxHelperUnix is the Unix-only helper process; see TestExecxHelper.
func TestExecxHelperUnix(t *testing.T) {
	if os.Getenv(helperEnvVar) != "1" {
		t.Skip("helper process")
	}
	args := helperArgs()
	if len(args) == 0 {
		os.Exit(2)
	}
	switch args[0] {
	case "pgrp":
		pgid, err := syscall.Getpgid(os.Getpid())
		if err != nil {
			os.Exit(2)
		}
		fmt.Fprintf(os.Stdout, "%d %d", os.Getpid(), pgid)
	case "ignoreterm":
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGTERM)
		fmt.Fprint(os.Stdout, "ready")
		time.Sleep(60 * time.Second)
	case "selfsignal":
		if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
			os.Exit(2)
		}
		time.Sleep(10 * time.Second)
	default:
		os.Exit(2)
	}
	os.Exit(0)
}

func helperArgvUnix(t *testing.T, mode string, args ...string) []string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	argv := []string{exe, "-test.run=^TestExecxHelperUnix$", "--", mode}
	return append(argv, args...)
}

func TestRunProcessGroupLeader(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgvUnix(t, "pgrp"),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	fields := strings.Fields(res.Stdout)
	if len(fields) != 2 {
		t.Fatalf("unexpected helper output %q", res.Stdout)
	}
	pid, err := strconv.Atoi(fields[0])
	if err != nil {
		t.Fatalf("pid %q: %v", fields[0], err)
	}
	pgid, err := strconv.Atoi(fields[1])
	if err != nil {
		t.Fatalf("pgid %q: %v", fields[1], err)
	}
	if pid != pgid {
		t.Fatalf("child pid %d is not its own process-group leader (pgid %d)", pid, pgid)
	}
}

func TestRunEscalatesToSIGKILL(t *testing.T) {
	start := time.Now()
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgvUnix(t, "ignoreterm"),
		Env:     helperEnvVars(),
		Timeout: 150 * time.Millisecond,
	})
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	elapsed := time.Since(start)
	if elapsed < 600*time.Millisecond {
		t.Fatalf("returned after %s; SIGKILL must wait for the grace period", elapsed)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("escalation took %s", elapsed)
	}
}

func TestRunReportsSignal(t *testing.T) {
	res, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:  t.TempDir(),
		Argv: helperArgvUnix(t, "selfsignal"),
		Env:  helperEnvVars(),
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Signal != syscall.SIGTERM {
		t.Fatalf("Signal = %v, want SIGTERM", res.Signal)
	}
	if res.ExitCode != -1 {
		t.Fatalf("ExitCode = %d, want -1 for a signaled process", res.ExitCode)
	}
}

func TestRunKillsProcessGroup(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "survived.txt")
	start := time.Now()
	_, err := newTestLocal(t).Run(context.Background(), Request{
		Dir:     t.TempDir(),
		Argv:    helperArgv(t, "spawn", marker),
		Env:     helperEnvVars(),
		Timeout: 200 * time.Millisecond,
	})
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v, want ErrTimeout", err)
	}
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("tree kill did not release the output pipe promptly: %s", elapsed)
	}
	// The grandchild writes the marker one second after it starts; if the
	// process group survived, it will still be running.
	time.Sleep(1500 * time.Millisecond)
	if _, statErr := os.Stat(marker); statErr == nil {
		t.Fatal("grandchild survived the process-group kill")
	}
}
