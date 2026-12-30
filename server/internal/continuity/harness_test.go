//go:build !windows

package continuity_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

var (
	buildOnce sync.Once
	buildDir  string
	buildErr  error
)

func TestMain(m *testing.M) {
	code := m.Run()
	if buildDir != "" {
		_ = os.RemoveAll(buildDir)
	}
	os.Exit(code)
}

func serverRoot(t *testing.T) string {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	// server/internal/continuity -> server
	return filepath.Clean(filepath.Join(wd, "..", ".."))
}

func signDarwinTestBinary(path string) error {
	if goruntime.GOOS != "darwin" {
		return nil
	}
	cmd := exec.Command("codesign", "--force", "--sign", "-", "--identifier", "dev.icode.runtime", path)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("codesign test binary %s: %v: %s", path, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func binaries(t *testing.T) string {
	t.Helper()
	buildOnce.Do(func() {
		dir, err := os.MkdirTemp("", "icode-continuity-bin-*")
		if err != nil {
			buildErr = err
			return
		}
		buildDir = dir
		root := filepath.Clean(filepath.Join(mustGetwd(), "..", ".."))
		for _, cmd := range []string{"icode-api", "icodelet", "icode-sessiond", "icode-runtime"} {
			out := filepath.Join(dir, cmd)
			c := exec.Command("go", "build", "-o", out, "./cmd/"+cmd)
			c.Dir = root
			if data, err := c.CombinedOutput(); err != nil {
				buildErr = fmt.Errorf("build %s: %v\n%s", cmd, err, data)
				return
			}
			if err := signDarwinTestBinary(out); err != nil {
				buildErr = err
				return
			}
		}
	})
	if buildErr != nil {
		t.Fatal(buildErr)
	}
	return buildDir
}

func mustGetwd() string {
	wd, _ := os.Getwd()
	return wd
}

type runtimeEnv struct {
	t         *testing.T
	binDir    string
	profile   string
	runtime   string
	client    *http.Client
	apiURL    string
	admin     string
	hostID    string
	caPath    string
	tokenFile string
}

func startRuntime(t *testing.T) *runtimeEnv {
	return startRuntimeWithBridge(t, false)
}

func startRuntimeWithBridge(t *testing.T, withBridge bool) *runtimeEnv {
	t.Helper()
	binDir := binaries(t)
	root := t.TempDir()
	profile := filepath.Join(root, "profile")
	runtimeRoot := filepath.Join(root, "runtime")
	args := []string{
		"launch", "--profile-dir", profile, "--runtime-root", runtimeRoot,
		"--version", "0.105.0", "--from-version", "0.104.0",
		"--mobile-listen", "127.0.0.1:0", "--idle-timeout", "30m",
		"--api-bin", filepath.Join(binDir, "icode-api"),
		"--host-bin", filepath.Join(binDir, "icodelet"),
		"--sessiond-bin", filepath.Join(binDir, "icode-sessiond"),
	}
	if withBridge {
		fakeBin := filepath.Join(root, "fake-bin")
		if err := os.MkdirAll(fakeBin, 0o755); err != nil {
			t.Fatal(err)
		}
		piScript := "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"pi 0.1.0\"; else echo \"pi 0.1.0\"; fi\n"
		if err := os.WriteFile(filepath.Join(fakeBin, "pi"), []byte(piScript), 0o755); err != nil {
			t.Fatal(err)
		}
		oldPath := os.Getenv("PATH")
		if err := os.Setenv("PATH", fakeBin+string(os.PathListSeparator)+oldPath); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Setenv("PATH", oldPath) })
		// Wrap the test binary as the bridge command so host/daemon spawn a
		// real stdio bridge process without requiring a Node install.
		testExe, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		wrapper := filepath.Join(root, "fake-bridge-node")
		script := "#!/bin/sh\nexec '" + strings.ReplaceAll(testExe, "'", "'\\''") + "' -test.run=^TestRuntimeHelperBridge$ --\n"
		if err := os.WriteFile(wrapper, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		args = append(args, "--bridge-node", wrapper, "--bridge-script", "fake-bridge.mjs",
			"--bridge-env", `{"GO_WANT_RUNTIME_BRIDGE":"1"}`)
	}
	out, err := runCLI(t, binDir, args...)
	if err != nil {
		t.Fatalf("launch runtime: %v\n%s", err, out)
	}
	var status struct {
		Endpoint struct {
			APIURL string `json:"apiUrl"`
			CAPath string `json:"caPath"`
			HostID string `json:"hostId"`
		} `json:"endpoint"`
	}
	if err := json.Unmarshal([]byte(out), &status); err != nil {
		t.Fatalf("parse launch output: %v\n%s", err, out)
	}
	if status.Endpoint.APIURL == "" {
		t.Fatalf("launch status has no endpoint: %s", out)
	}
	env := &runtimeEnv{
		t: t, binDir: binDir, profile: profile, runtime: runtimeRoot,
		apiURL: status.Endpoint.APIURL, caPath: status.Endpoint.CAPath,
		hostID: status.Endpoint.HostID, tokenFile: filepath.Join(profile, "admin.token"),
	}
	env.client = tlsClient(t, env.caPath)
	data, err := os.ReadFile(env.tokenFile)
	if err != nil {
		t.Fatalf("read admin token: %v", err)
	}
	env.admin = strings.TrimSpace(string(data))
	t.Cleanup(func() {
		_, _ = runCLI(t, binDir, "stop-all", "--profile-dir", profile, "--runtime-root", runtimeRoot)
	})
	return env
}

func runCLI(t *testing.T, binDir string, args ...string) (string, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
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

func tlsClient(t *testing.T, caPath string) *http.Client {
	t.Helper()
	pem, err := os.ReadFile(caPath)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		t.Fatal("invalid CA PEM")
	}
	return &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}}
}

func (e *runtimeEnv) api(method, path string, body, out any) error {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, e.apiURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+e.admin)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(data)))
	}
	if out != nil && len(data) > 0 {
		return json.Unmarshal(data, out)
	}
	return nil
}

func (e *runtimeEnv) setupWorktree() string {
	e.t.Helper()
	repoDir := filepath.Join(e.t.TempDir(), "repo")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		e.t.Fatal(err)
	}
	runGit(e.t, repoDir, "init", "-b", "main")
	runGit(e.t, repoDir, "config", "user.email", "test@example.com")
	runGit(e.t, repoDir, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0o600); err != nil {
		e.t.Fatal(err)
	}
	runGit(e.t, repoDir, "add", "README.md")
	runGit(e.t, repoDir, "commit", "-m", "init")
	var repoResp struct {
		Repo struct {
			ID string `json:"id"`
		} `json:"repo"`
	}
	if err := e.api(http.MethodPost, "/v1/hosts/"+e.hostID+"/repos", map[string]any{"path": repoDir}, &repoResp); err != nil {
		e.t.Fatalf("add repo: %v", err)
	}
	var wtResp struct {
		Worktree struct {
			ID string `json:"id"`
		} `json:"worktree"`
	}
	if err := e.api(http.MethodPost, "/v1/hosts/"+e.hostID+"/repos/"+repoResp.Repo.ID+"/worktrees", map[string]any{"branch": "feature/continuity"}, &wtResp); err != nil {
		e.t.Fatalf("add worktree: %v", err)
	}
	return wtResp.Worktree.ID
}

func (e *runtimeEnv) createSession(worktreeID, kind, harness string, extra map[string]any) string {
	e.t.Helper()
	body := map[string]any{"kind": kind, "harness": harness, "title": kind + "-" + harness}
	if kind == "terminal" {
		body["cols"] = 100
		body["rows"] = 30
	}
	for k, v := range extra {
		body[k] = v
	}
	var sessResp struct {
		Session struct {
			ID string `json:"id"`
		} `json:"session"`
	}
	if err := e.api(http.MethodPost, "/v1/hosts/"+e.hostID+"/worktrees/"+worktreeID+"/sessions", body, &sessResp); err != nil {
		e.t.Fatalf("create %s session: %v", kind, err)
	}
	if sessResp.Session.ID == "" {
		e.t.Fatal("empty session id")
	}
	return sessResp.Session.ID
}

func (e *runtimeEnv) createShellSession() (sessionID, worktreeID string) {
	e.t.Helper()
	worktreeID = e.setupWorktree()
	sessionID = e.createSession(worktreeID, "terminal", "shell", nil)
	return sessionID, worktreeID
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

type terminalWS struct {
	conn   *websocket.Conn
	cancel context.CancelFunc
	buf    []byte
}

func (e *runtimeEnv) openTerminal(sessionID string) *terminalWS {
	e.t.Helper()
	var ticketResp struct {
		Ticket string `json:"ticket"`
	}
	if err := e.api(http.MethodPost, "/v1/ws-tickets", map[string]any{
		"purpose": "terminal", "hostId": e.hostID, "sessionId": sessionID,
	}, &ticketResp); err != nil {
		e.t.Fatalf("ws ticket: %v", err)
	}
	wsURL := strings.Replace(e.apiURL, "https://", "wss://", 1) +
		"/v1/hosts/" + e.hostID + "/sessions/" + sessionID + "/terminal?ticket=" + url.QueryEscape(ticketResp.Ticket) + "&cols=100&rows=30"
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPClient: e.client})
	if err != nil {
		e.t.Fatalf("dial terminal ws: %v", err)
	}
	tw := &terminalWS{conn: conn, cancel: cancel}
	// Wait for attached.
	readCtx, readCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer readCancel()
	for {
		_, data, err := conn.Read(readCtx)
		if err != nil {
			e.t.Fatalf("read terminal attach: %v", err)
		}
		var msg map[string]any
		_ = json.Unmarshal(data, &msg)
		if msg["type"] == "error" {
			e.t.Fatalf("terminal attach error: %s", data)
		}
		if msg["type"] == "attached" {
			break
		}
	}
	// Acquire input lease.
	writeCtx, writeCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer writeCancel()
	if err := conn.Write(writeCtx, websocket.MessageText, []byte(`{"type":"lease","action":"acquire"}`)); err != nil {
		e.t.Fatalf("lease write: %v", err)
	}
	return tw
}

func (tw *terminalWS) sendInput(input string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	payload, _ := json.Marshal(map[string]any{
		"type": "input", "dataB64": base64.StdEncoding.EncodeToString([]byte(input)),
	})
	return tw.conn.Write(ctx, websocket.MessageText, payload)
}

func (tw *terminalWS) readUntil(needle string, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	for {
		_, data, err := tw.conn.Read(ctx)
		if err != nil {
			return fmt.Errorf("read terminal (seen %q): %w", string(tw.buf), err)
		}
		var msg struct {
			Type    string `json:"type"`
			DataB64 string `json:"dataB64"`
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if json.Unmarshal(data, &msg) != nil {
			continue
		}
		switch msg.Type {
		case "data", "snapshot":
			chunk, _ := base64.StdEncoding.DecodeString(msg.DataB64)
			tw.buf = append(tw.buf, chunk...)
			if len(tw.buf) > 256*1024 {
				tw.buf = tw.buf[len(tw.buf)-128*1024:]
			}
			if strings.Contains(string(tw.buf), needle) {
				return nil
			}
		case "error":
			return fmt.Errorf("terminal error %s: %s", msg.Code, msg.Message)
		case "exit":
			return fmt.Errorf("terminal exited while waiting for %q: %s", needle, data)
		}
	}
}

func (tw *terminalWS) close() {
	if tw.conn != nil {
		_ = tw.conn.Close(websocket.StatusNormalClosure, "done")
	}
}

func (e *runtimeEnv) status() (map[string]any, error) {
	out, err := runCLI(e.t, e.binDir, "status", "--profile-dir", e.profile, "--runtime-root", e.runtime)
	if err != nil {
		return nil, fmt.Errorf("%v: %s", err, out)
	}
	var value map[string]any
	if err := json.Unmarshal([]byte(out), &value); err != nil {
		return nil, fmt.Errorf("parse status: %w: %s", err, out)
	}
	return value, nil
}

func (e *runtimeEnv) waitHostOnline() {
	e.t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		var hosts struct {
			Hosts []struct {
				ID     string `json:"id"`
				Online bool   `json:"online"`
			} `json:"hosts"`
		}
		if err := e.api(http.MethodGet, "/v1/hosts", nil, &hosts); err == nil {
			for _, h := range hosts.Hosts {
				if h.ID == e.hostID && h.Online {
					return
				}
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	e.t.Fatal("host did not come online")
}

func (e *runtimeEnv) slotPIDs() map[string]int {
	e.t.Helper()
	out := map[string]int{}
	dir := filepath.Join(e.profile, "sessiond", "slots")
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			continue
		}
		var reg struct {
			Version string `json:"version"`
			PID     int    `json:"pid"`
		}
		if json.Unmarshal(data, &reg) == nil && reg.PID > 0 {
			out[reg.Version] = reg.PID
		}
	}
	return out
}

func (e *runtimeEnv) processPIDs() map[string]int {
	e.t.Helper()
	out := map[string]int{}
	dir := filepath.Join(e.runtime, "state", "processes")
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			continue
		}
		var rec struct {
			Role string `json:"role"`
			PID  int    `json:"pid"`
		}
		if json.Unmarshal(data, &rec) == nil && rec.PID > 0 {
			out[rec.Role] = rec.PID
		}
	}
	return out
}

func (e *runtimeEnv) makePayload(dest, version string) {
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
		info, _ := os.Stat(src)
		if err := os.WriteFile(filepath.Join(dest, name), data, info.Mode().Perm()); err != nil {
			e.t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		components[name] = map[string]any{"path": name, "sha256": hex.EncodeToString(sum[:])}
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

func TestRuntimeTerminalContinuityAcrossUpgrade(t *testing.T) {
	env := startRuntime(t)
	env.waitHostOnline()
	sessionID, _ := env.createShellSession()
	deadline := time.Now().Add(15 * time.Second)
	for {
		slots := env.slotPIDs()
		if len(slots) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("sessiond slot was not created")
		}
		time.Sleep(100 * time.Millisecond)
	}
	slotsBefore := env.slotPIDs()
	if _, ok := slotsBefore["0.105.0"]; !ok {
		t.Fatalf("expected 0.105.0 slot, got %v", slotsBefore)
	}
	procsBefore := env.processPIDs()
	if procsBefore["api"] <= 0 || procsBefore["host"] <= 0 {
		t.Fatalf("process registry = %v", procsBefore)
	}

	term1 := env.openTerminal(sessionID)
	defer term1.close()
	token := fmt.Sprintf("CONTINUITY_%d", time.Now().UnixNano())
	if err := term1.sendInput("export ICODE_CONT=$((40+2)); echo " + token + "\n"); err != nil {
		t.Fatal(err)
	}
	if err := term1.readUntil(token, 10*time.Second); err != nil {
		t.Fatal(err)
	}
	term1.close()

	// Restart the API: UI reconnects, shell process keeps its variable state.
	out, err := runCLI(t, env.binDir, "restart-api", "--profile-dir", env.profile, "--runtime-root", env.runtime)
	if err != nil {
		t.Fatalf("restart-api: %v\n%s", err, out)
	}
	procsAfterAPI := env.processPIDs()
	if procsAfterAPI["api"] == procsBefore["api"] {
		t.Fatal("API PID did not change after restart-api")
	}
	if procsAfterAPI["host"] != procsBefore["host"] {
		t.Fatalf("host restarted with API restart: %v -> %v", procsBefore, procsAfterAPI)
	}
	env.waitHostOnline()
	term2 := env.openTerminal(sessionID)
	if err := term2.sendInput("echo VALUE=$ICODE_CONT\n"); err != nil {
		t.Fatal(err)
	}
	if err := term2.readUntil("VALUE=42", 10*time.Second); err != nil {
		t.Fatalf("shell state lost after API restart: %v", err)
	}
	term2.close()

	// Hand over the host to a candidate version without stopping the daemon.
	out, err = runCLI(t, env.binDir, "handover-host", "--profile-dir", env.profile, "--runtime-root", env.runtime)
	if err != nil {
		t.Fatalf("handover-host: %v\n%s", err, out)
	}
	procsAfterHost := env.processPIDs()
	if procsAfterHost["host"] == procsBefore["host"] {
		t.Fatal("host PID did not change after handover-host")
	}
	if procsAfterHost["api"] != procsAfterAPI["api"] {
		t.Fatalf("API PID changed during host handover: %v -> %v", procsAfterAPI, procsAfterHost)
	}
	if got := env.slotPIDs(); got["0.105.0"] != slotsBefore["0.105.0"] {
		t.Fatalf("daemon slot PID changed during host handover: %v -> %v", slotsBefore, got)
	}
	env.waitHostOnline()
	term3 := env.openTerminal(sessionID)
	if err := term3.sendInput("echo AFTER_HOST=$ICODE_CONT\n"); err != nil {
		t.Fatal(err)
	}
	if err := term3.readUntil("AFTER_HOST=42", 10*time.Second); err != nil {
		t.Fatalf("shell state lost after host handover: %v", err)
	}
	term3.close()

	// Stage and apply a newer runtime. Existing session stays on the old slot.
	payload := filepath.Join(t.TempDir(), "payload-0.106.0")
	env.makePayload(payload, "0.106.0")
	if out, err := runCLI(t, env.binDir, "stage", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--payload-dir", payload); err != nil {
		t.Fatalf("stage: %v\n%s", err, out)
	}
	if out, err := runCLI(t, env.binDir, "apply", "--profile-dir", env.profile, "--runtime-root", env.runtime, "--target", "0.106.0"); err != nil {
		t.Fatalf("apply: %v\n%s", err, out)
	}
	if got := env.processPIDs(); got["api"] == procsAfterHost["api"] || got["host"] == procsAfterHost["host"] {
		t.Fatalf("processes did not move to applied version: %v", got)
	}
	if got := env.slotPIDs(); got["0.105.0"] != slotsBefore["0.105.0"] {
		t.Fatalf("existing session slot changed after apply: %v", got)
	}
	env.waitHostOnline()
	term4 := env.openTerminal(sessionID)
	if err := term4.sendInput("echo AFTER_APPLY=$ICODE_CONT\n"); err != nil {
		t.Fatal(err)
	}
	if err := term4.readUntil("AFTER_APPLY=42", 10*time.Second); err != nil {
		t.Fatalf("shell state lost after runtime apply: %v", err)
	}
	term4.close()

	// A new session uses the new daemon slot version.
	session2, _ := env.createShellSession()
	deadline = time.Now().Add(15 * time.Second)
	for {
		slots := env.slotPIDs()
		if slots["0.106.0"] > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("new daemon slot for 0.106.0 not created: %v", slots)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if got := env.slotPIDs(); got["0.105.0"] != slotsBefore["0.105.0"] {
		t.Fatalf("old daemon slot changed when new slot started: %v", got)
	}
	term5 := env.openTerminal(session2)
	if err := term5.sendInput("echo SECOND_SESSION\n"); err != nil {
		t.Fatal(err)
	}
	if err := term5.readUntil("SECOND_SESSION", 10*time.Second); err != nil {
		t.Fatalf("new session in new slot failed: %v", err)
	}
	term5.close()

	// Stopping one session leaves the other alive.
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/sessions/"+session2+"/stop", nil, nil); err != nil {
		t.Fatalf("stop session2: %v", err)
	}
	term6 := env.openTerminal(sessionID)
	if err := term6.sendInput("echo STILL_ALIVE=$ICODE_CONT\n"); err != nil {
		t.Fatal(err)
	}
	if err := term6.readUntil("STILL_ALIVE=42", 10*time.Second); err != nil {
		t.Fatalf("other session died when stopping session2: %v", err)
	}
	term6.close()
}
