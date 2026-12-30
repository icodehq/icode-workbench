//go:build !windows

package continuity_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// TestStopAndQuitFinalizesLiveSessionsForDowngrade verifies that Stop & Quit
// stops live owner sessions through the host (so durable rows are finalized)
// before tearing processes down, allowing downgrade-check to succeed while a
// live session still blocks it.
func TestStopAndQuitFinalizesLiveSessionsForDowngrade(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()
	sessionID, _ := env.createShellSession()
	term := env.openTerminal(sessionID)
	if err := term.sendInput("export STOP_QUIT_VAR=live; echo STOP_QUIT_READY\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("STOP_QUIT_READY", 10*time.Second); err != nil {
		t.Fatal(err)
	}
	term.close()

	type checkResult struct {
		Allowed      bool `json:"allowed"`
		LiveSessions []struct {
			ID string `json:"id"`
		} `json:"liveSessions"`
		Requires []string `json:"requires"`
	}
	readCheck := func() checkResult {
		t.Helper()
		out, err := runCLI(t, env.binDir, "downgrade-check", "--target", "0.102.0",
			"--profile-dir", env.profile, "--runtime-root", env.runtime)
		if err != nil {
			t.Fatalf("downgrade-check: %v\n%s", err, out)
		}
		var result checkResult
		if err := json.Unmarshal([]byte(out), &result); err != nil {
			t.Fatalf("parse downgrade-check: %v\n%s", err, out)
		}
		return result
	}

	before := readCheck()
	if before.Allowed {
		t.Fatalf("downgrade-check allowed with live session: %+v", before)
	}
	found := false
	for _, live := range before.LiveSessions {
		if live.ID == sessionID {
			found = true
		}
	}
	if !found {
		t.Fatalf("live session %s missing from downgrade-check: %+v", sessionID, before)
	}

	var managerRecord struct {
		PID int `json:"pid"`
	}
	managerPath := filepath.Join(env.runtime, "state", "manager.json")
	if data, err := os.ReadFile(managerPath); err != nil {
		t.Fatalf("read manager record: %v", err)
	} else if err := json.Unmarshal(data, &managerRecord); err != nil || managerRecord.PID <= 0 {
		t.Fatalf("parse manager record: %v %s", err, data)
	}
	if out, err := runCLI(t, env.binDir, "stop-all", "--profile-dir", env.profile, "--runtime-root", env.runtime); err != nil {
		t.Fatalf("stop-all: %v\n%s", err, out)
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if syscall.Kill(managerRecord.PID, 0) != nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if syscall.Kill(managerRecord.PID, 0) == nil {
		t.Fatalf("runtime manager %d stayed alive after Stop & Quit", managerRecord.PID)
	}
	after := readCheck()
	if !after.Allowed {
		t.Fatalf("downgrade-check blocked after Stop & Quit: %+v", after)
	}
	if len(after.LiveSessions) != 0 {
		t.Fatalf("live sessions remained after Stop & Quit: %+v", after.LiveSessions)
	}
	hasPrepare := false
	for _, requirement := range after.Requires {
		if requirement == "downgrade-prepare" {
			hasPrepare = true
		}
	}
	if !hasPrepare {
		t.Fatalf("downgrade-check after Stop & Quit did not require downgrade-prepare: %+v", after)
	}
}
