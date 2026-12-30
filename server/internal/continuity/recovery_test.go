//go:build !windows

package continuity_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestRuntimeHostCrashAdoptionAndUpdatePolicy(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()
	worktreeID := env.setupWorktree()
	sessionID := env.createSession(worktreeID, "terminal", "shell", nil)
	deadline := time.Now().Add(15 * time.Second)
	for len(env.slotPIDs()) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("sessiond slot not created")
		}
		time.Sleep(100 * time.Millisecond)
	}
	slotsBefore := env.slotPIDs()
	procsBefore := env.processPIDs()
	term1 := env.openTerminal(sessionID)
	if err := term1.sendInput("export CRASH_VAR=alive; echo CRASH_READY\n"); err != nil {
		t.Fatal(err)
	}
	if err := term1.readUntil("CRASH_READY", 10*time.Second); err != nil {
		t.Fatal(err)
	}
	term1.close()

	// Hard-kill the host to simulate a host crash (no graceful quiesce).
	if err := syscall.Kill(procsBefore["host"], syscall.SIGKILL); err != nil {
		t.Fatalf("kill host: %v", err)
	}
	deadline = time.Now().Add(20 * time.Second)
	var procsAfter map[string]int
	for time.Now().Before(deadline) {
		procsAfter = env.processPIDs()
		if procsAfter["host"] > 0 && procsAfter["host"] != procsBefore["host"] {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if procsAfter["host"] == procsBefore["host"] || procsAfter["host"] == 0 {
		t.Fatalf("host was not restarted after crash: before=%v after=%v", procsBefore, procsAfter)
	}
	if procsAfter["api"] != procsBefore["api"] {
		t.Fatalf("API restarted during host crash recovery: %v -> %v", procsBefore, procsAfter)
	}
	if got := env.slotPIDs(); got["0.104.0"] != slotsBefore["0.104.0"] {
		t.Fatalf("daemon slot changed after host crash: %v -> %v", slotsBefore, got)
	}
	env.waitHostOnline()
	term2 := env.openTerminal(sessionID)
	if err := term2.sendInput("echo CRASH_STATE=$CRASH_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term2.readUntil("CRASH_STATE=alive", 15*time.Second); err != nil {
		t.Fatalf("terminal did not survive host crash: %v", err)
	}
	term2.close()

	// Enter restricted security-update mode: new sessions/turns are blocked,
	// existing sessions continue, and nothing is stopped silently.
	deadlineValue := time.Now().Add(-time.Second).UTC().Format(time.RFC3339)
	if out, err := runCLI(t, env.binDir, "update-policy", "--profile-dir", env.profile, "--runtime-root", env.runtime,
		"--target", "0.106.0", "--mandatory", "--deadline", deadlineValue, "--reason", "security update required"); err != nil {
		t.Fatalf("update-policy: %v\n%s", err, out)
	}
	status, err := env.status()
	if err != nil {
		t.Fatal(err)
	}
	update, _ := status["update"].(map[string]any)
	if update == nil || update["restricted"] != true || update["blockNewSessions"] != true || update["blockNewTurns"] != true {
		t.Fatalf("update status = %#v", status["update"])
	}
	var blocked struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	err = env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/worktrees/"+worktreeID+"/sessions",
		map[string]any{"kind": "terminal", "harness": "shell"}, &blocked)
	if err == nil {
		t.Fatal("new session was allowed in restricted mode")
	}
	if blocked.Error.Code != "update_required" && !contains(err.Error(), "update_required") {
		t.Fatalf("restricted session create error = %v", err)
	}
	term3 := env.openTerminal(sessionID)
	if err := term3.sendInput("echo STILL_RUNNING=$CRASH_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term3.readUntil("STILL_RUNNING=alive", 10*time.Second); err != nil {
		t.Fatalf("restricted mode stopped existing session: %v", err)
	}
	term3.close()
	var sessionCount struct {
		Sessions []struct {
			ID    string `json:"id"`
			State string `json:"state"`
		} `json:"sessions"`
	}
	if err := env.api(http.MethodGet, "/v1/hosts/"+env.hostID+"/sessions", nil, &sessionCount); err != nil {
		t.Fatal(err)
	}
	if len(sessionCount.Sessions) != 1 || sessionCount.Sessions[0].State != "live" {
		t.Fatalf("sessions in restricted mode = %+v", sessionCount.Sessions)
	}
	if out, err := runCLI(t, env.binDir, "update-policy", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--clear"); err != nil {
		t.Fatalf("clear update-policy: %v\n%s", err, out)
	}
	// New sessions work again after the policy is cleared.
	env.createSession(worktreeID, "terminal", "shell", nil)
}

func TestRuntimeStorageMoveWithDaemonSessions(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()
	worktreeID := env.setupWorktree()
	sessionID := env.createSession(worktreeID, "terminal", "shell", nil)
	// Wait for the daemon slot to own the session.
	deadline := time.Now().Add(15 * time.Second)
	for len(env.slotPIDs()) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("sessiond slot not created")
		}
		time.Sleep(100 * time.Millisecond)
	}
	term := env.openTerminal(sessionID)
	if err := term.sendInput("echo MOVE_READY\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("MOVE_READY", 10*time.Second); err != nil {
		t.Fatal(err)
	}
	term.close()
	target := filepath.Join(t.TempDir(), "moved-host-data")
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/storage/move", map[string]any{"dataDir": target}, nil); err != nil {
		t.Fatalf("storage move: %v", err)
	}
	// The host exits, manager runs storage-move, updates the location pointer
	// and restarts the host using the new data directory.
	deadline = time.Now().Add(45 * time.Second)
	for time.Now().Before(deadline) {
		data, err := os.ReadFile(filepath.Join(env.profile, "host-location.json"))
		if err == nil {
			var location struct {
				DataDir string `json:"dataDir"`
			}
			if json.Unmarshal(data, &location) == nil && location.DataDir == target {
				break
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	data, err := os.ReadFile(filepath.Join(env.profile, "host-location.json"))
	if err != nil {
		t.Fatalf("read location: %v", err)
	}
	var location struct {
		DataDir string `json:"dataDir"`
	}
	if err := json.Unmarshal(data, &location); err != nil || location.DataDir != target {
		t.Fatalf("location = %s err=%v", data, err)
	}
	env.waitHostOnline()
	// The moved host has its own database and can start a new session.
	var hosts struct {
		Hosts []struct {
			ID     string `json:"id"`
			Online bool   `json:"online"`
		} `json:"hosts"`
	}
	if err := env.api(http.MethodGet, "/v1/hosts", nil, &hosts); err != nil {
		t.Fatal(err)
	}
	online := false
	for _, h := range hosts.Hosts {
		if h.ID == env.hostID && h.Online {
			online = true
		}
	}
	if !online {
		t.Fatal("moved host did not come online")
	}
	if _, err := os.Stat(filepath.Join(target, "host.db")); err != nil {
		t.Fatalf("moved host.db missing: %v", err)
	}
	// Old data directory is retained as the cleanup backup.
	if _, err := os.Stat(filepath.Join(env.profile, "host.db")); err != nil {
		t.Fatalf("old host data was deleted before cleanup: %v", err)
	}
	// A new terminal session launches under the moved data directory and its
	// daemon slot registry is created there.
	newSession := env.createSession(worktreeID, "terminal", "shell", nil)
	deadline = time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		entries, _ := os.ReadDir(filepath.Join(target, "sessiond", "slots"))
		if len(entries) > 0 {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	entries, _ := os.ReadDir(filepath.Join(target, "sessiond", "slots"))
	if len(entries) == 0 {
		t.Fatal("moved host did not create a daemon slot in the new data directory")
	}
	term2 := env.openTerminal(newSession)
	if err := term2.sendInput("echo AFTER_MOVE\n"); err != nil {
		t.Fatal(err)
	}
	if err := term2.readUntil("AFTER_MOVE", 10*time.Second); err != nil {
		t.Fatalf("session after storage move failed: %v", err)
	}
	term2.close()
	// The pre-move session was stopped explicitly by the move.
	var snapshot struct {
		Session struct {
			State string `json:"state"`
		} `json:"session"`
	}
	if err := env.api(http.MethodGet, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID, nil, &snapshot); err == nil {
		if snapshot.Session.State == "live" || snapshot.Session.State == "starting" {
			t.Fatalf("pre-move session still live: %+v", snapshot.Session)
		}
	}
}

func contains(value, needle string) bool {
	for i := 0; i+len(needle) <= len(value); i++ {
		if value[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}

func (e *runtimeEnv) makeFailingPayload(dest, version, failingComponent string) {
	e.t.Helper()
	if err := os.MkdirAll(dest, 0o755); err != nil {
		e.t.Fatal(err)
	}
	components := map[string]any{}
	for _, name := range []string{"icode-api", "icodelet", "icode-sessiond"} {
		src := filepath.Join(e.binDir, name)
		data, err := os.ReadFile(src)
		if err != nil {
			e.t.Fatal(err)
		}
		mode := os.FileMode(0o755)
		if name == failingComponent {
			// A valid hashed component that cannot execute; the manager must
			// detect the failed apply and roll back without losing sessions.
			data = []byte("not an executable\n")
			mode = 0o644
		}
		if err := os.WriteFile(filepath.Join(dest, name), data, mode); err != nil {
			e.t.Fatal(err)
		}
		hash := sha256.Sum256(data)
		components[name] = map[string]any{"path": name, "sha256": hex.EncodeToString(hash[:])}
	}
	manifest := map[string]any{
		"version": version, "apiVersion": version, "hostVersion": version, "daemonVersion": version,
		"apiProtocol":    map[string]int{"min": 2, "max": 3},
		"hostProtocol":   map[string]int{"min": 2, "max": 3},
		"daemonProtocol": map[string]int{"min": 1, "max": 1},
		"components":     components,
	}
	data, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(filepath.Join(dest, "manifest.json"), data, 0o600); err != nil {
		e.t.Fatal(err)
	}
}

func TestRuntimeApplyFailureRollsBackWithoutStoppingSession(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()
	worktreeID := env.setupWorktree()
	sessionID := env.createSession(worktreeID, "terminal", "shell", nil)
	deadline := time.Now().Add(15 * time.Second)
	for len(env.slotPIDs()) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("sessiond slot not created")
		}
		time.Sleep(100 * time.Millisecond)
	}
	slotsBefore := env.slotPIDs()
	procsBefore := env.processPIDs()
	term := env.openTerminal(sessionID)
	if err := term.sendInput("export ROLLBACK_VAR=kept; echo ROLLBACK_READY\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("ROLLBACK_READY", 10*time.Second); err != nil {
		t.Fatal(err)
	}
	term.close()

	// API fails to start in the candidate version: apply must roll back.
	payload := filepath.Join(t.TempDir(), "payload-0.105.0")
	env.makeFailingPayload(payload, "0.105.0", "icode-api")
	if out, err := runCLI(t, env.binDir, "stage", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--payload-dir", payload); err != nil {
		t.Fatalf("stage failing API: %v\n%s", err, out)
	}
	if out, err := runCLI(t, env.binDir, "apply", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--target", "0.105.0"); err == nil {
		t.Fatalf("apply with failing API unexpectedly succeeded:\n%s", out)
	}
	env.waitHostOnline()
	status, err := env.status()
	if err != nil {
		t.Fatal(err)
	}
	current, _ := status["current"].(map[string]any)
	if current == nil || current["apiVersion"] != "0.104.0" || current["hostVersion"] != "0.104.0" {
		t.Fatalf("current after API failure rollback = %#v", status["current"])
	}
	if procs := env.processPIDs(); procs["host"] != procsBefore["host"] {
		t.Fatalf("host PID changed during API-only rollback: %v -> %v", procsBefore, procs)
	}
	if got := env.slotPIDs(); got["0.104.0"] != slotsBefore["0.104.0"] {
		t.Fatalf("daemon slot changed during rollback: %v -> %v", slotsBefore, got)
	}
	term = env.openTerminal(sessionID)
	if err := term.sendInput("echo AFTER_API_ROLLBACK=$ROLLBACK_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("AFTER_API_ROLLBACK=kept", 10*time.Second); err != nil {
		t.Fatalf("session lost after API apply rollback: %v", err)
	}
	term.close()

	// Host handover fails in the candidate version; restore current + API and
	// start the previous host again, which adopts the daemon session.
	payload2 := filepath.Join(t.TempDir(), "payload-0.106.0")
	env.makeFailingPayload(payload2, "0.106.0", "icodelet")
	if out, err := runCLI(t, env.binDir, "stage", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--payload-dir", payload2); err != nil {
		t.Fatalf("stage failing host: %v\n%s", err, out)
	}
	if out, err := runCLI(t, env.binDir, "apply", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--target", "0.106.0"); err == nil {
		t.Fatalf("apply with failing host unexpectedly succeeded:\n%s", out)
	}
	env.waitHostOnline()
	status, err = env.status()
	if err != nil {
		t.Fatal(err)
	}
	current, _ = status["current"].(map[string]any)
	if current == nil || current["apiVersion"] != "0.104.0" || current["hostVersion"] != "0.104.0" {
		t.Fatalf("current after host failure rollback = %#v", status["current"])
	}
	if got := env.slotPIDs(); got["0.104.0"] != slotsBefore["0.104.0"] {
		t.Fatalf("daemon slot changed during host rollback: %v -> %v", slotsBefore, got)
	}
	term = env.openTerminal(sessionID)
	if err := term.sendInput("echo AFTER_HOST_ROLLBACK=$ROLLBACK_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("AFTER_HOST_ROLLBACK=kept", 10*time.Second); err != nil {
		t.Fatalf("session lost after host apply rollback: %v", err)
	}
	term.close()
}

func TestRuntimeManagerRestartAdoptsRunningProcesses(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()
	worktreeID := env.setupWorktree()
	sessionID := env.createSession(worktreeID, "terminal", "shell", nil)
	deadline := time.Now().Add(15 * time.Second)
	for len(env.slotPIDs()) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("sessiond slot not created")
		}
		time.Sleep(100 * time.Millisecond)
	}
	procsBefore := env.processPIDs()
	slotsBefore := env.slotPIDs()
	statusBefore, err := env.status()
	if err != nil {
		t.Fatal(err)
	}
	managerPID := int(statusBefore["managerPid"].(float64))
	term := env.openTerminal(sessionID)
	if err := term.sendInput("export MANAGER_VAR=adopted; echo MANAGER_READY\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("MANAGER_READY", 10*time.Second); err != nil {
		t.Fatal(err)
	}
	term.close()

	// Kill the manager itself; API, host and daemon slots are detached and
	// must keep running while a fresh manager adopts them.
	if err := syscall.Kill(managerPID, syscall.SIGKILL); err != nil {
		t.Fatalf("kill manager: %v", err)
	}
	time.Sleep(300 * time.Millisecond)
	out, err := runCLI(t, env.binDir, "launch", "--profile-dir", env.profile, "--runtime-root", env.runtime,
		"--version", "0.104.0", "--from-version", "0.103.0",
		"--api-bin", filepath.Join(env.binDir, "icode-api"),
		"--host-bin", filepath.Join(env.binDir, "icodelet"),
		"--sessiond-bin", filepath.Join(env.binDir, "icode-sessiond"))
	if err != nil {
		t.Fatalf("relaunch after manager kill: %v\n%s", err, out)
	}
	statusAfter, err := env.status()
	if err != nil {
		t.Fatal(err)
	}
	if int(statusAfter["managerPid"].(float64)) == managerPID {
		t.Fatal("manager PID did not change")
	}
	procsAfter := env.processPIDs()
	if procsAfter["api"] != procsBefore["api"] || procsAfter["host"] != procsBefore["host"] {
		t.Fatalf("manager adoption restarted children: before=%v after=%v", procsBefore, procsAfter)
	}
	if got := env.slotPIDs(); got["0.104.0"] != slotsBefore["0.104.0"] {
		t.Fatalf("manager adoption changed daemon slot: %v -> %v", slotsBefore, got)
	}
	env.waitHostOnline()
	term2 := env.openTerminal(sessionID)
	if err := term2.sendInput("echo ADOPTED=$MANAGER_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term2.readUntil("ADOPTED=adopted", 10*time.Second); err != nil {
		t.Fatalf("session lost after manager restart: %v", err)
	}
	term2.close()
}

func TestRuntimeIdleExitWithoutSessions(t *testing.T) {
	binDir := binaries(t)
	root := t.TempDir()
	profile := filepath.Join(root, "profile")
	runtimeRoot := filepath.Join(root, "runtime")
	out, err := runCLI(t, binDir, "launch", "--profile-dir", profile, "--runtime-root", runtimeRoot,
		"--version", "0.104.0", "--from-version", "0.103.0",
		"--mobile-listen", "127.0.0.1:0", "--idle-timeout", "2s",
		"--api-bin", filepath.Join(binDir, "icode-api"),
		"--host-bin", filepath.Join(binDir, "icodelet"),
		"--sessiond-bin", filepath.Join(binDir, "icode-sessiond"))
	if err != nil {
		t.Fatalf("launch: %v\n%s", err, out)
	}
	t.Cleanup(func() {
		_, _ = runCLI(t, binDir, "stop-all", "--profile-dir", profile, "--runtime-root", runtimeRoot)
	})
	var status struct {
		Endpoint struct {
			APIURL string `json:"apiUrl"`
		} `json:"endpoint"`
		Processes []struct {
			Role string `json:"role"`
			PID  int    `json:"pid"`
		} `json:"processes"`
	}
	if err := json.Unmarshal([]byte(out), &status); err != nil {
		t.Fatal(err)
	}
	pids := map[string]int{}
	for _, proc := range status.Processes {
		pids[proc.Role] = proc.PID
	}
	if pids["api"] == 0 || pids["host"] == 0 {
		t.Fatalf("launch processes = %v", pids)
	}
	// Wait for the idle timeout to stop API/host and exit the manager.
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		apiAlive := syscall.Kill(pids["api"], 0) == nil
		hostAlive := syscall.Kill(pids["host"], 0) == nil
		managerAlive := true
		if data, err := os.ReadFile(filepath.Join(runtimeRoot, "state", "manager.json")); err == nil {
			var record struct {
				PID int `json:"pid"`
			}
			if json.Unmarshal(data, &record) == nil && record.PID > 0 {
				managerAlive = syscall.Kill(record.PID, 0) == nil
			}
		} else {
			managerAlive = false
		}
		if !apiAlive && !hostAlive && !managerAlive {
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
	t.Fatalf("runtime did not idle-exit; api=%d host=%d", pids["api"], pids["host"])
}
