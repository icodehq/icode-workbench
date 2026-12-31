//go:build !windows

package runtimectl_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

var (
	runtimeBuildOnce sync.Once
	runtimeBuildDir  string
	runtimeBuildErr  error
)

func TestMain(m *testing.M) {
	code := m.Run()
	if runtimeBuildDir != "" {
		_ = os.RemoveAll(runtimeBuildDir)
	}
	os.Exit(code)
}

func runtimeBinaries(t *testing.T) string {
	t.Helper()
	runtimeBuildOnce.Do(func() {
		dir, err := os.MkdirTemp("", "icode-runtimectl-bin-*")
		if err != nil {
			runtimeBuildErr = err
			return
		}
		runtimeBuildDir = dir
		wd, err := os.Getwd()
		if err != nil {
			runtimeBuildErr = err
			return
		}
		root := filepath.Clean(filepath.Join(wd, "..", ".."))
		for _, name := range []string{"icode-api", "icodelet", "icode-sessiond", "icode-runtime"} {
			out := filepath.Join(dir, name)
			cmd := exec.Command("go", "build", "-o", out, "./cmd/"+name)
			cmd.Dir = root
			if data, err := cmd.CombinedOutput(); err != nil {
				runtimeBuildErr = fmt.Errorf("build %s: %v\n%s", name, err, data)
				return
			}
		}
	})
	if runtimeBuildErr != nil {
		t.Fatal(runtimeBuildErr)
	}
	return runtimeBuildDir
}

func runRuntimeCLI(t *testing.T, binDir string, args ...string) (string, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(binDir, "icode-runtime"), args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return strings.TrimSpace(string(out)) + "\n" + strings.TrimSpace(stderr.String()), err
	}
	return strings.TrimSpace(string(out)), nil
}

func managerPID(runtimeRoot string) int {
	data, err := os.ReadFile(filepath.Join(runtimeRoot, "state", "manager.json"))
	if err != nil {
		return 0
	}
	var rec struct {
		PID int `json:"pid"`
	}
	if json.Unmarshal(data, &rec) != nil {
		return 0
	}
	return rec.PID
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

func TestManagerKeepalivePreventsIdleStop(t *testing.T) {
	binDir := runtimeBinaries(t)
	root := t.TempDir()
	profile := filepath.Join(root, "profile")
	runtimeRoot := filepath.Join(root, "runtime")
	const idleTimeout = 3 * time.Second
	common := []string{"--profile-dir", profile, "--runtime-root", runtimeRoot}

	launchArgs := append([]string{
		"launch",
		"--version", "0.106.4",
		"--from-version", "0.106.4",
		"--mobile-listen", "127.0.0.1:0",
		"--idle-timeout", idleTimeout.String(),
		"--api-bin", filepath.Join(binDir, "icode-api"),
		"--host-bin", filepath.Join(binDir, "icodelet"),
		"--sessiond-bin", filepath.Join(binDir, "icode-sessiond"),
	}, common...)
	if out, err := runRuntimeCLI(t, binDir, launchArgs...); err != nil {
		t.Fatalf("launch runtime: %v\n%s", err, out)
	}
	t.Cleanup(func() {
		_, _ = runRuntimeCLI(t, binDir, append([]string{"stop-all"}, common...)...)
	})

	logPath := filepath.Join(profile, "logs", "manager.log")
	readLog := func() string {
		data, _ := os.ReadFile(logPath)
		return string(data)
	}
	pid := managerPID(runtimeRoot)
	if pid <= 0 || !processAlive(pid) {
		t.Fatalf("manager is not running after launch (pid=%d)", pid)
	}

	// Periodic keepalive control calls keep lastActive fresh past the idle
	// timeout. Without them the manager would stop 3s after launch.
	keepaliveDeadline := time.Now().Add(5 * time.Second)
	ticks := 0
	for time.Now().Before(keepaliveDeadline) {
		if out, err := runRuntimeCLI(t, binDir, append([]string{"keepalive"}, common...)...); err != nil {
			t.Fatalf("keepalive failed: %v\n%s", err, out)
		}
		ticks++
		if current := managerPID(runtimeRoot); current != pid || !processAlive(pid) {
			t.Fatalf("manager exited while keepalive calls were sent (pid %d -> %d)\n%s", pid, current, readLog())
		}
		time.Sleep(500 * time.Millisecond)
	}
	if ticks < 8 {
		t.Fatalf("expected at least 8 keepalive ticks, got %d", ticks)
	}
	logText := readLog()
	if strings.Contains(logText, "runtime idle; stopping API/host and exiting manager") {
		t.Fatalf("manager idle-stopped despite keepalive calls:\n%s", logText)
	}
	keepaliveLines := strings.Count(logText, "runtime keepalive")
	if keepaliveLines < 8 {
		t.Fatalf("expected keepalive calls in manager.log, got %d:\n%s", keepaliveLines, logText)
	}
	t.Logf("manager pid=%d stayed alive for %d keepalive ticks past the %s idle timeout", pid, ticks, idleTimeout)

	// Stop calling keepalive: the manager must idle-stop and exit.
	stopDeadline := time.Now().Add(idleTimeout + 15*time.Second)
	var stoppedLog string
	for time.Now().Before(stopDeadline) {
		logText = readLog()
		if strings.Contains(logText, "runtime idle; stopping API/host and exiting manager") && !processAlive(pid) {
			stoppedLog = logText
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if stoppedLog == "" {
		t.Fatalf("manager did not idle-stop after keepalive stopped (alive=%v):\n%s", processAlive(pid), readLog())
	}
	if current := managerPID(runtimeRoot); current != 0 {
		t.Fatalf("manager.json still present after idle stop (pid=%d)", current)
	}
	if _, err := os.Stat(filepath.Join(runtimeRoot, "state", "processes", "api.json")); err == nil {
		t.Fatalf("API process record still present after idle stop:\n%s", stoppedLog)
	}
	for _, line := range strings.Split(stoppedLog, "\n") {
		if strings.Contains(line, "runtime idle") || strings.Contains(line, "runtime manager shutting down") {
			t.Logf("%s", line)
		}
	}
}
