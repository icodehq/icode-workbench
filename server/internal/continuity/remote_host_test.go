//go:build !windows

package continuity_test

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// TestRemoteHostModeUpgradeAndOptInRequest exercises the remote host runtime
// mode on a second host data dir: enrollment, host-only manager, CLI
// stage/apply with session continuity, and an API-triggered upgrade through
// the explicit allowRemoteUpgrade opt-in.
func TestRemoteHostModeUpgradeAndOptInRequest(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()

	var tokenResp struct {
		Token string `json:"token"`
	}
	if err := env.api(http.MethodPost, "/v1/enrollment-tokens", map[string]any{
		"label": "remote-host-test", "ttlSeconds": 300,
	}, &tokenResp); err != nil {
		t.Fatalf("mint enrollment token: %v", err)
	}
	if tokenResp.Token == "" {
		t.Fatal("empty enrollment token")
	}

	remoteRoot := t.TempDir()
	remoteProfile := filepath.Join(remoteRoot, "profile")
	remoteRuntime := filepath.Join(remoteRoot, "runtime")
	if err := os.MkdirAll(remoteProfile, 0o700); err != nil {
		t.Fatal(err)
	}
	enroll := exec.Command(filepath.Join(env.binDir, "icodelet"), "enroll",
		"--api", env.apiURL, "--token", tokenResp.Token, "--name", "remote-test",
		"--data-dir", remoteProfile, "--api-ca", env.caPath)
	if out, err := enroll.CombinedOutput(); err != nil {
		t.Fatalf("enroll remote host: %v\n%s", err, out)
	}
	var identity struct {
		HostID string `json:"hostId"`
	}
	identityData, err := os.ReadFile(filepath.Join(remoteProfile, "host.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(identityData, &identity); err != nil || identity.HostID == "" {
		t.Fatalf("parse remote host.json: %v %s", err, identityData)
	}
	remoteHostID := identity.HostID

	remoteArgs := func(command string, extra ...string) []string {
		args := []string{command, "--profile-dir", remoteProfile, "--runtime-root", remoteRuntime}
		return append(args, extra...)
	}
	t.Cleanup(func() {
		_, _ = runCLI(t, env.binDir, remoteArgs("stop-all")...)
	})
	if out, err := runCLI(t, env.binDir, remoteArgs("launch",
		"--host-mode", "--version", "0.104.0", "--from-version", "0.103.0",
		"--host-bin", filepath.Join(env.binDir, "icodelet"),
		"--sessiond-bin", filepath.Join(env.binDir, "icode-sessiond"),
		"--idle-timeout", "30m")...); err != nil {
		t.Fatalf("launch remote host mode: %v\n%s", err, out)
	}
	waitRemoteOnline := func() map[string]any {
		t.Helper()
		deadline := time.Now().Add(25 * time.Second)
		for time.Now().Before(deadline) {
			var hosts struct {
				Hosts []map[string]any `json:"hosts"`
			}
			if err := env.api(http.MethodGet, "/v1/hosts", nil, &hosts); err == nil {
				for _, host := range hosts.Hosts {
					if host["id"] == remoteHostID && host["online"] == true {
						return host
					}
				}
			}
			time.Sleep(200 * time.Millisecond)
		}
		t.Fatal("remote host did not come online in the API")
		return nil
	}
	waitRemoteOnline()

	// Route the shared API helpers at the remote host for repo/session work.
	primaryHostID := env.hostID
	env.hostID = remoteHostID
	defer func() { env.hostID = primaryHostID }()
	worktreeID := env.setupWorktree()
	sessionID := env.createSession(worktreeID, "terminal", "shell", nil)
	term := env.openTerminal(sessionID)
	if err := term.sendInput("export REMOTE_VAR=remote42; echo REMOTE_READY\n"); err != nil {
		t.Fatal(err)
	}
	if err := term.readUntil("REMOTE_READY", 10*time.Second); err != nil {
		t.Fatalf("remote terminal: %v", err)
	}
	term.close()

	// CLI stage + apply on the remote host-only manager must hand the host
	// over and keep the daemon-owned terminal session alive.
	payload105 := filepath.Join(remoteRoot, "payload-0.105.0")
	env.makePayload(payload105, "0.105.0")
	if out, err := runCLI(t, env.binDir, remoteArgs("stage", "--payload-dir", payload105)...); err != nil {
		t.Fatalf("remote stage: %v\n%s", err, out)
	}
	if out, err := runCLI(t, env.binDir, remoteArgs("apply", "--target", "0.105.0")...); err != nil {
		t.Fatalf("remote apply: %v\n%s", err, out)
	}
	waitRemoteOnline()
	readCurrent := func() struct {
		APIVersion    string `json:"apiVersion"`
		HostVersion   string `json:"hostVersion"`
		DaemonVersion string `json:"daemonVersion"`
	} {
		t.Helper()
		var current struct {
			APIVersion    string `json:"apiVersion"`
			HostVersion   string `json:"hostVersion"`
			DaemonVersion string `json:"daemonVersion"`
		}
		data, err := os.ReadFile(filepath.Join(remoteRuntime, "current.json"))
		if err != nil {
			t.Fatalf("read remote current.json: %v", err)
		}
		if err := json.Unmarshal(data, &current); err != nil {
			t.Fatalf("parse remote current.json: %v %s", err, data)
		}
		return current
	}
	if current := readCurrent(); current.HostVersion != "0.105.0" || current.DaemonVersion != "0.105.0" {
		t.Fatalf("remote current after apply = %+v", current)
	}
	term2 := env.openTerminal(sessionID)
	if err := term2.sendInput("echo REMOTE_AFTER_APPLY=$REMOTE_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term2.readUntil("REMOTE_AFTER_APPLY=remote42", 15*time.Second); err != nil {
		t.Fatalf("remote terminal did not survive remote apply: %v", err)
	}
	term2.close()

	// Opt-in API-triggered upgrade: without allowRemoteUpgrade the host rejects
	// the request (tested in host unit tests); with opt-in the request file is
	// processed by the host-mode manager and the session survives again.
	if err := os.WriteFile(filepath.Join(remoteProfile, "remote-runtime.json"),
		[]byte(`{"allowRemoteUpgrade": true}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	payload106 := filepath.Join(remoteRoot, "payload-0.106.0")
	env.makePayload(payload106, "0.106.0")
	if out, err := runCLI(t, env.binDir, remoteArgs("stage", "--payload-dir", payload106)...); err != nil {
		t.Fatalf("remote stage 0.106: %v\n%s", err, out)
	}
	var upgradeResult struct {
		Accepted      bool   `json:"accepted"`
		TargetVersion string `json:"targetVersion"`
	}
	if err := env.api(http.MethodPost, "/v1/hosts/"+remoteHostID+"/upgrade",
		map[string]any{"targetVersion": "0.106.0"}, &upgradeResult); err != nil {
		t.Fatalf("API host.upgrade: %v", err)
	}
	if !upgradeResult.Accepted || upgradeResult.TargetVersion != "0.106.0" {
		t.Fatalf("upgrade result = %+v", upgradeResult)
	}
	waitRemoteOnline()
	deadline := time.Now().Add(20 * time.Second)
	resultPath := filepath.Join(remoteRuntime, "state", "upgrade-result.json")
	for time.Now().Before(deadline) {
		var result struct {
			OK            bool   `json:"ok"`
			TargetVersion string `json:"targetVersion"`
		}
		if data, err := os.ReadFile(resultPath); err == nil && json.Unmarshal(data, &result) == nil && result.OK && result.TargetVersion == "0.106.0" {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	var finalResult struct {
		OK            bool   `json:"ok"`
		TargetVersion string `json:"targetVersion"`
		Error         string `json:"error"`
	}
	resultData, readErr := os.ReadFile(resultPath)
	if readErr != nil || json.Unmarshal(resultData, &finalResult) != nil || !finalResult.OK || finalResult.TargetVersion != "0.106.0" {
		t.Fatalf("remote upgrade result missing or failed: %v %s", readErr, resultData)
	}
	waitRemoteOnline()
	if current := readCurrent(); current.HostVersion != "0.106.0" || current.DaemonVersion != "0.106.0" {
		t.Fatalf("remote current after opt-in upgrade = %+v", current)
	}
	term3 := env.openTerminal(sessionID)
	if err := term3.sendInput("echo REMOTE_AFTER_OPTIN=$REMOTE_VAR\n"); err != nil {
		t.Fatal(err)
	}
	if err := term3.readUntil("REMOTE_AFTER_OPTIN=remote42", 15*time.Second); err != nil {
		t.Fatalf("remote terminal did not survive opt-in upgrade: %v", err)
	}
	term3.close()
}
