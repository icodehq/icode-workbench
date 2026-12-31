package runtimectl

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/host"
	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

// ManagerOptions configures the runtime manager.
type ManagerOptions struct {
	Paths         runtime.Paths
	Version       string
	FromVersion   string
	APIBin        string
	HostBin       string
	SessiondBin   string
	LauncherBin   string
	BridgeNode    string
	BridgeScript  string
	BridgeEnvJSON string
	MobileListen  string
	IdleTimeout   time.Duration
	// HostMode runs only icodelet + session daemon slots (no local API), used
	// by remote host OS services managed by an administrator.
	HostMode bool
	Logger   *slog.Logger
}

// Manager supervises the per-user API/host runtime and owns runtime state.
type Manager struct {
	opts   ManagerOptions
	paths  runtime.Paths
	logger *slog.Logger

	mu           sync.Mutex
	opMu         sync.Mutex
	api          *runtime.ProcessRecord
	host         *runtime.ProcessRecord
	lastActive   time.Time
	desiredStop  bool
	stopping     bool
	shutdownCh   chan struct{}
	shutdownOnce sync.Once
	token        string
	controlLn    net.Listener
}

// NewManager constructs a manager.
func NewManager(opts ManagerOptions) *Manager {
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.HostMode && opts.IdleTimeout == 0 {
		opts.IdleTimeout = -1
	} else if opts.IdleTimeout == 0 {
		opts.IdleTimeout = 30 * time.Minute
	}
	if opts.MobileListen == "" {
		opts.MobileListen = "127.0.0.1:0"
	}
	if opts.FromVersion == "" {
		opts.FromVersion = "0.104.0"
	}
	return &Manager{
		opts: opts, paths: opts.Paths, logger: opts.Logger,
		lastActive: time.Now(), shutdownCh: make(chan struct{}),
	}
}

type managerRecord struct {
	PID          int       `json:"pid"`
	ProcessStart string    `json:"processStart"`
	Version      string    `json:"version"`
	StartedAt    time.Time `json:"startedAt"`
}

// Run starts the control server and supervises runtime processes until the
// context is cancelled or runtime.shutdown/stop-all is requested.
func (m *Manager) Run(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := m.prepare(); err != nil {
		return err
	}
	m.opMu.Lock()
	err := m.ensureRunning(ctx, false)
	m.opMu.Unlock()
	if err != nil {
		m.closeControl()
		return err
	}
	go m.supervise(ctx)
	select {
	case <-ctx.Done():
		m.shutdown("context")
	case <-m.shutdownCh:
	}
	m.closeControl()
	return nil
}

func (m *Manager) prepare() error {
	for _, dir := range []string{m.paths.StateDir(), m.paths.LogsDir(), m.paths.PinsDir(), m.paths.ProcessesDir(), m.paths.RuntimeRoot} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	buf := make([]byte, 32)
	_, _ = rand.Read(buf)
	m.token = hex.EncodeToString(buf)
	if err := runtime.WriteFileAtomic(m.paths.ManagerTokenFile(), []byte(m.token+"\n"), 0o600); err != nil {
		return err
	}
	if _, err := m.paths.ReadCurrent(); errors.Is(err, os.ErrNotExist) {
		version := m.opts.Version
		if version == "" {
			version = "dev"
		}
		_ = m.paths.WriteCurrent(runtime.Current{
			APIVersion: version, HostVersion: version,
			DaemonVersion: version, SupervisorVersion: version,
		})
	}
	ln, err := localipc.Listen(m.paths.ManagerSocket())
	if err != nil {
		return err
	}
	m.controlLn = ln
	start, _ := runtime.ProcessStartTime(os.Getpid())
	_ = runtime.WriteJSONAtomic(filepath.Join(m.paths.StateDir(), "manager.json"), managerRecord{
		PID: os.Getpid(), ProcessStart: start, Version: m.opts.Version, StartedAt: runtime.NowUTC(),
	})
	go m.acceptControl(ln)
	return nil
}

var _ = context.Background

// controlLn is stored separately to keep prepare simple.
func (m *Manager) closeControl() {
	if m.controlLn != nil {
		_ = m.controlLn.Close()
	}
	_ = os.Remove(filepath.Join(m.paths.StateDir(), "manager.json"))
	if goruntime.GOOS != "windows" {
		_ = os.Remove(m.paths.ManagerSocket())
	}
	_ = os.Remove(m.paths.ManagerTokenFile())
}

func (m *Manager) requestShutdown() {
	m.shutdownOnce.Do(func() { close(m.shutdownCh) })
}

func (m *Manager) shutdown(reason string) {
	m.mu.Lock()
	already := m.stopping
	m.stopping = true
	m.mu.Unlock()
	if !already {
		m.logger.Info("runtime manager shutting down", "reason", reason)
	}
	// shutdownOnce makes repeated calls idempotent; even when stopAll already
	// set stopping to freeze supervision, shutdown must still close shutdownCh
	// so the manager process exits after Stop & Quit.
	m.requestShutdown()
}

func (m *Manager) acceptControl(ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		if !localipc.PeerAllowed(conn) {
			_ = conn.Close()
			m.logger.Warn("runtime control rejected peer with different uid")
			continue
		}
		go m.serveControl(conn)
	}
}

func (m *Manager) serveControl(conn net.Conn) {
	defer conn.Close()
	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 64*1024), 4<<20)
	for scanner.Scan() {
		var req ControlRequest
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			_ = writeControlResponse(conn, ControlResponse{Error: &ControlError{Code: "invalid_request", Message: "invalid control JSON"}})
			continue
		}
		if !validToken(m.token, req.Token) {
			_ = writeControlResponse(conn, ControlResponse{ID: req.ID, Error: &ControlError{Code: "unauthorized", Message: "invalid manager token"}})
			return
		}
		m.mu.Lock()
		m.lastActive = time.Now()
		m.mu.Unlock()
		resp := m.handleControl(conn, &req)
		resp.ID = req.ID
		m.auditControl(req.Method, resp)
		_ = writeControlResponse(conn, resp)
		if req.Method == MethodStopAll {
			go func() {
				time.Sleep(100 * time.Millisecond)
				m.shutdown("stop-all")
			}()
		}
		if req.Method == MethodShutdown {
			go func() {
				time.Sleep(50 * time.Millisecond)
				m.shutdown("rpc")
			}()
		}
	}
}

func writeControlResponse(conn net.Conn, resp ControlResponse) error {
	data, err := json.Marshal(resp)
	if err != nil {
		return err
	}
	_, err = conn.Write(append(data, '\n'))
	return err
}

func controlError(code string, err error) *ControlError {
	if err == nil {
		return nil
	}
	return &ControlError{Code: code, Message: err.Error()}
}

func (m *Manager) handleControl(_ net.Conn, req *ControlRequest) ControlResponse {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	m.mu.Lock()
	stopping := m.stopping
	m.mu.Unlock()
	if stopping && req.Method != MethodStatus && req.Method != MethodShutdown {
		// Stop & Quit already stopped the children; let the manager finish
		// exiting and have CLI downgrade/continuity operations fall back to
		// their direct paths instead of racing manager shutdown mid-restore.
		return ControlResponse{Error: controlError("manager_stopping", errors.New("runtime manager is stopping"))}
	}
	var (
		result any
		err    error
	)
	switch req.Method {
	case MethodEnsure:
		m.opMu.Lock()
		err = m.ensureRunning(ctx, true)
		m.opMu.Unlock()
		if err == nil {
			result, err = m.Status(ctx)
		}
	case MethodStatus:
		result, err = m.Status(ctx)
	case MethodKeepalive:
		m.logger.Info("runtime keepalive")
		result = map[string]any{"ok": true}
	case MethodStage:
		var p StageParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ControlResponse{Error: controlError("invalid_params", err)}
		}
		m.opMu.Lock()
		result, err = runtime.StagePayload(p.PayloadDir, m.paths)
		m.opMu.Unlock()
	case MethodApply:
		var p VersionParams
		_ = json.Unmarshal(req.Params, &p)
		m.opMu.Lock()
		result, err = m.applyVersion(ctx, p.Version)
		m.opMu.Unlock()
	case MethodRestartAPI:
		var p VersionParams
		_ = json.Unmarshal(req.Params, &p)
		m.opMu.Lock()
		err = m.restartAPI(ctx, p.Version)
		m.opMu.Unlock()
		if err == nil {
			result, err = m.Status(ctx)
		}
	case MethodHandoverHost:
		var p VersionParams
		_ = json.Unmarshal(req.Params, &p)
		m.opMu.Lock()
		err = m.handoverHost(ctx, p.Version)
		m.opMu.Unlock()
		if err == nil {
			result, err = m.Status(ctx)
		}
	case MethodPreferDaemon:
		var p VersionParams
		_ = json.Unmarshal(req.Params, &p)
		m.opMu.Lock()
		err = m.preferDaemon(p.Version)
		m.opMu.Unlock()
		if err == nil {
			result, err = m.Status(ctx)
		}
	case MethodStopAll:
		m.opMu.Lock()
		err = m.stopAll(ctx, true)
		m.opMu.Unlock()
		if err == nil {
			result, err = m.Status(ctx)
		}
	case MethodShutdown:
		result = map[string]any{"ok": true}
	case MethodDowngradeCheck:
		var p DowngradeParams
		_ = json.Unmarshal(req.Params, &p)
		if strings.TrimSpace(p.TargetVersion) == "" {
			return ControlResponse{Error: controlError("invalid_params", errors.New("targetVersion is required"))}
		}
		result = runtime.DowngradeCheckFor(m.paths, p.TargetVersion, m.runtimeRunning())
	case MethodDowngradePrepare:
		var p DowngradeParams
		_ = json.Unmarshal(req.Params, &p)
		from := p.FromVersion
		if from == "" {
			from = m.currentVersion()
		}
		result, err = runtime.DowngradePrepare(m.paths, p.TargetVersion, from)
	case MethodContinuityAck:
		result, err = runtime.AcknowledgeContinuity(m.paths)
	case MethodContinuityShown:
		result, err = runtime.MarkContinuitySummaryShown(m.paths)
	case MethodLoginStart:
		var p LoginStartParams
		_ = json.Unmarshal(req.Params, &p)
		launcher := p.Launcher
		if launcher == "" {
			launcher = m.resolveLauncher()
		}
		result, err = runtime.SetLoginStart(m.paths, p.Enabled, launcher)
	case MethodGC:
		result, err = m.paths.GC()
	case MethodRollback:
		m.opMu.Lock()
		err = m.rollback(ctx)
		m.opMu.Unlock()
		if err == nil {
			result, err = m.Status(ctx)
		}
	case MethodUpdatePolicy:
		var p UpdatePolicyParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return ControlResponse{Error: controlError("invalid_params", err)}
		}
		result, err = m.setUpdatePolicy(p)
	case MethodRestartImpact:
		var p VersionParams
		_ = json.Unmarshal(req.Params, &p)
		result = m.restartImpact(p.Version)
	default:
		return ControlResponse{Error: &ControlError{Code: "unsupported_method", Message: "unknown method: " + req.Method}}
	}
	if err != nil {
		code := "runtime_error"
		var ce *ControlError
		if errors.As(err, &ce) {
			code = ce.Code
		}
		return ControlResponse{Error: &ControlError{Code: code, Message: err.Error()}}
	}
	var raw json.RawMessage
	if result != nil {
		data, marshalErr := json.Marshal(result)
		if marshalErr != nil {
			return ControlResponse{Error: controlError("encode_error", marshalErr)}
		}
		raw = data
	}
	return ControlResponse{Result: raw}
}

func (m *Manager) auditControl(method string, resp ControlResponse) {
	switch method {
	case MethodStatus, MethodRestartImpact, MethodEnsure, MethodKeepalive:
		return
	}
	entry := map[string]any{
		"time": runtime.NowUTC(), "method": method,
		"ok": resp.Error == nil,
	}
	if resp.Error != nil {
		entry["error"] = resp.Error.Message
	}
	data, err := json.Marshal(entry)
	if err != nil {
		return
	}
	path := filepath.Join(m.paths.LogsDir(), "audit.jsonl")
	if file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		_, _ = file.Write(append(data, '\n'))
		_ = file.Close()
	}
}

// cleanupStaleSlots removes daemon slot registries whose process is gone so
// stale sockets/tokens/spools do not accumulate across crashes.
func (m *Manager) cleanupStaleSlots() {
	slotsDir := filepath.Join(m.hostDataDir(), "sessiond", "slots")
	entries, err := os.ReadDir(slotsDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		path := filepath.Join(slotsDir, entry.Name())
		var reg sessiond.SlotRegistry
		if runtime.ReadJSON(path, &reg) != nil {
			continue
		}
		if runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			continue
		}
		_ = os.Remove(path)
		if reg.TokenFile != "" {
			_ = os.Remove(reg.TokenFile)
		}
		if reg.Endpoint != "" && goruntime.GOOS != "windows" {
			_ = os.Remove(reg.Endpoint)
		}
		_ = os.RemoveAll(filepath.Join(m.hostDataDir(), "sessiond", "spool", reg.SlotID))
	}
}

// ensureRunning starts missing API/host processes. When clearStopped is true
// (explicit app/CLI launch) the desired.stopped marker is cleared.
func (m *Manager) ensureRunning(ctx context.Context, clearStopped bool) error {
	if clearStopped {
		if _, err := os.Stat(m.paths.DesiredFile()); err == nil {
			_ = os.Remove(m.paths.DesiredFile())
			m.mu.Lock()
			m.desiredStop = false
			m.mu.Unlock()
		}
	}
	if _, err := runtime.EnsureContinuity(m.paths, m.opts.FromVersion, m.opts.Version); err != nil {
		return fmt.Errorf("continuity marker: %w", err)
	}
	m.cleanupStaleSlots()
	if err := m.adoptProcesses(ctx); err != nil {
		m.logger.Warn("runtime adopt failed", "error", err)
	}
	m.mu.Lock()
	apiAlive := m.api != nil && runtime.ProcessAlive(m.api.PID, m.api.ProcessStart)
	hostAlive := m.host != nil && runtime.ProcessAlive(m.host.PID, m.host.ProcessStart)
	m.mu.Unlock()
	if !m.opts.HostMode && !apiAlive {
		if err := m.startAPI(ctx, m.currentVersion(), 0); err != nil {
			return err
		}
	}
	if !hostAlive {
		if err := m.startHost(ctx, m.currentVersion()); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) adoptProcesses(ctx context.Context) error {
	records, err := m.paths.LoadProcesses()
	if err != nil {
		return nil
	}
	byRole := map[string]runtime.ProcessRecord{}
	for _, rec := range records {
		byRole[rec.Role] = rec
	}
	if rec, ok := byRole["api"]; ok && runtime.ProcessAlive(rec.PID, rec.ProcessStart) {
		if ep, err := runtime.ReadEndpoint(m.paths); err == nil && ep.APIPID == rec.PID && m.apiHealthy(ctx) {
			m.mu.Lock()
			m.api = &rec
			m.mu.Unlock()
		} else {
			_ = m.stopRecord(rec, 5*time.Second)
			m.paths.RemoveProcess("api")
		}
	}
	if rec, ok := byRole["host"]; ok && runtime.ProcessAlive(rec.PID, rec.ProcessStart) {
		m.mu.Lock()
		m.host = &rec
		m.mu.Unlock()
	} else if ok {
		m.paths.RemoveProcess("host")
	}
	return nil
}

func (m *Manager) hostData() string {
	dir := runtime.HostDataDir(m.paths.ProfileDir)
	if dir != "" && dir != m.paths.HostDataDir {
		m.paths.HostDataDir = dir
	}
	return dir
}

func (m *Manager) hostDataDir() string {
	if dir := m.hostData(); dir != "" {
		return dir
	}
	return m.paths.HostDataDir
}

func (m *Manager) currentVersion() string {
	if current, err := m.paths.ReadCurrent(); err == nil && current != nil && current.APIVersion != "" {
		return current.APIVersion
	}
	if m.opts.Version != "" {
		return m.opts.Version
	}
	return "dev"
}

func (m *Manager) current() *runtime.Current {
	if current, err := m.paths.ReadCurrent(); err == nil && current != nil {
		return current
	}
	version := m.currentVersion()
	return &runtime.Current{APIVersion: version, HostVersion: version, DaemonVersion: version, SupervisorVersion: version}
}

func (m *Manager) componentVersion(kind string) string {
	current := m.current()
	switch kind {
	case "api":
		if current.APIVersion != "" {
			return current.APIVersion
		}
	case "host":
		if current.HostVersion != "" {
			return current.HostVersion
		}
	case "daemon":
		if current.DaemonVersion != "" {
			return current.DaemonVersion
		}
	}
	return m.currentVersion()
}

func (m *Manager) resolveBinary(component, version, override string) string {
	if version != "" {
		if path, err := m.paths.ResolveComponentBinary(version, component); err == nil {
			return path
		}
	}
	if override != "" {
		return override
	}
	if component == "icode-sessiond" && m.opts.SessiondBin != "" {
		return m.opts.SessiondBin
	}
	exe, _ := os.Executable()
	dir := filepath.Dir(exe)
	name := component
	if goruntime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(name), ".exe") {
		name += ".exe"
	}
	candidate := filepath.Join(dir, name)
	if _, err := os.Stat(candidate); err == nil {
		return candidate
	}
	return override
}

func (m *Manager) resolveLauncher() string {
	if m.opts.LauncherBin != "" {
		return m.opts.LauncherBin
	}
	if info, err := os.Stat(m.paths.LauncherPath()); err == nil && !info.IsDir() {
		return m.paths.LauncherPath()
	}
	if path, err := m.paths.ResolveComponentBinary(m.currentVersion(), "icode-runtime"); err == nil {
		return path
	}
	exe, _ := os.Executable()
	return exe
}

func (m *Manager) resolveBridge(version string) (string, string) {
	node := m.opts.BridgeNode
	script := m.opts.BridgeScript
	if node == "" {
		for _, name := range []string{"node", "bridge-node"} {
			if path, err := m.paths.ResolveComponentBinary(version, name); err == nil {
				node = path
				break
			}
		}
	}
	if script == "" {
		for _, name := range []string{"icode-bridge.mjs", "icode-bridge"} {
			if path, err := m.paths.ResolveComponentBinary(version, name); err == nil {
				script = path
				break
			}
		}
	}
	return node, script
}

func (m *Manager) startAPI(ctx context.Context, version string, preferredPort int) error {
	apiBin := m.resolveBinary("icode-api", version, m.opts.APIBin)
	if apiBin == "" {
		return errors.New("runtime: icode-api binary not found")
	}
	if _, err := os.Stat(apiBin); err != nil {
		return fmt.Errorf("runtime: icode-api binary unavailable: %w", err)
	}
	certs, fingerprint, err := runtime.EnsureLocalTLS(m.paths.ProfileDir)
	if err != nil {
		return err
	}
	port, err := runtime.AllocateAPIPort(m.paths, preferredPort)
	if err != nil {
		return err
	}
	hostData := m.hostDataDir()
	hostConfig := filepath.Join(hostData, "host.json")
	enrollmentToken := ""
	if _, err := os.Stat(hostConfig); errors.Is(err, os.ErrNotExist) {
		token, err := mintEnrollmentToken(apiBin, m.paths.ProfileDir)
		if err != nil {
			return err
		}
		enrollmentToken = token
	}
	logPath := filepath.Join(m.paths.LogsDir(), "api-"+version+".log")
	args := []string{
		"run", "--listen", fmt.Sprintf("127.0.0.1:%d", port),
		"--tls-cert", certs.Cert, "--tls-key", certs.Key,
		"--data-dir", m.paths.ProfileDir,
		"--mobile-listen", m.opts.MobileListen,
		"--update-state-file", m.paths.UpdateFile(),
		"--continuity-file", m.paths.ContinuityFile(),
	}
	proc, err := runtime.StartDetached(apiBin, args, nil, logPath)
	if err != nil {
		return err
	}
	start, _ := runtime.ProcessStartTime(proc.Pid)
	rec := runtime.ProcessRecord{
		Role: "api", Version: version, PID: proc.Pid, ProcessStart: start,
		Endpoint: runtime.APIURLFromPort(port), Args: args, StartedAt: runtime.NowUTC(), LogPath: logPath,
	}
	if err := m.paths.PinForProcess(rec); err != nil {
		m.logger.Warn("runtime api pin failed", "error", err)
	}
	if err := m.writeEndpoint(port, certs.CA, fingerprint, proc.Pid); err != nil {
		_ = m.stopRecord(rec, 5*time.Second)
		return err
	}
	if err := m.waitAPIHealthy(ctx, 30*time.Second); err != nil {
		_ = m.stopRecord(rec, 5*time.Second)
		m.paths.RemoveProcess("api")
		return err
	}
	if enrollmentToken != "" {
		hostBin := m.resolveBinary("icodelet", m.current().HostVersion, m.opts.HostBin)
		if hostBin == "" {
			_ = m.stopRecord(rec, 5*time.Second)
			return errors.New("runtime: icodelet binary not found for local enrollment")
		}
		hostname, _ := os.Hostname()
		if hostname == "" {
			hostname = "local"
		}
		if err := enrollHost(hostBin, runtime.APIURLFromPort(port), certs.CA, enrollmentToken, hostData, hostname); err != nil {
			_ = m.stopRecord(rec, 5*time.Second)
			m.paths.RemoveProcess("api")
			return err
		}
	}
	if err := updateHostAPIURL(hostConfig, runtime.APIURLFromPort(port)); err != nil {
		m.logger.Warn("update host api url failed", "error", err)
	}
	runtime.RefreshEndpointHost(m.paths)
	if endpoint, err := runtime.ReadEndpoint(m.paths); err == nil {
		rec.Endpoint = endpoint.APIURL
	}
	m.mu.Lock()
	m.api = &rec
	m.mu.Unlock()
	return nil
}

func (m *Manager) writeEndpoint(port int, caPath, fingerprint string, apiPID int) error {
	hostID := readHostIDFile(filepath.Join(m.hostDataDir(), "host.json"))
	return runtime.WriteEndpoint(m.paths, runtime.Endpoint{
		Version: m.currentVersion(), APIURL: runtime.APIURLFromPort(port),
		CAPath: caPath, CertFingerprint: fingerprint,
		AdminTokenPath: filepath.Join(m.paths.ProfileDir, "admin.token"),
		ManagerSocket:  m.paths.ManagerSocket(), HostID: hostID, APIPID: apiPID,
	})
}

func readHostIDFile(path string) string {
	var identity struct {
		HostID string `json:"hostId"`
	}
	if runtime.ReadJSON(path, &identity) != nil {
		return ""
	}
	return strings.TrimSpace(identity.HostID)
}

func (m *Manager) startHost(ctx context.Context, version string) error {
	hostBin := m.resolveBinary("icodelet", version, m.opts.HostBin)
	if hostBin == "" {
		return errors.New("runtime: icodelet binary not found")
	}
	if _, err := os.Stat(hostBin); err != nil {
		return fmt.Errorf("runtime: icodelet binary unavailable: %w", err)
	}
	sessiondBin := m.resolveBinary("icode-sessiond", m.current().DaemonVersion, m.opts.SessiondBin)
	if sessiondBin == "" {
		return errors.New("runtime: icode-sessiond binary not found")
	}
	hostData := m.hostDataDir()
	apiURL := ""
	caPath := ""
	hostID := ""
	if !m.opts.HostMode {
		endpoint, err := runtime.ReadEndpoint(m.paths)
		if err != nil {
			return fmt.Errorf("runtime: endpoint unavailable: %w", err)
		}
		apiURL = endpoint.APIURL
		caPath = endpoint.CAPath
		hostID = endpoint.HostID
	} else {
		var identity struct {
			APIURL string `json:"apiUrl"`
			CAFile string `json:"caFile"`
			HostID string `json:"hostId"`
		}
		if runtime.ReadJSON(filepath.Join(hostData, "host.json"), &identity) == nil {
			apiURL, caPath, hostID = identity.APIURL, identity.CAFile, identity.HostID
		}
	}
	node, script := m.resolveBridge(version)
	logPath := filepath.Join(m.paths.LogsDir(), "host-"+version+".log")
	args := []string{
		"run", "--data-dir", hostData,
		"--location-file", filepath.Join(m.paths.ProfileDir, "host-location.json"),
	}
	if caPath != "" {
		args = append(args, "--api-ca", caPath)
	}
	if !m.opts.HostMode {
		args = append(args, "--endpoint-file", m.paths.EndpointFile())
	}
	args = append(args,
		"--session-daemon", sessiondBin,
		"--runtime-root", m.paths.RuntimeRoot,
	)
	if node != "" && script != "" {
		args = append(args, "--bridge-node", node, "--bridge-script", script)
	}
	env := os.Environ()
	if m.opts.BridgeEnvJSON != "" {
		env = append(env, "ICODE_BRIDGE_ENV="+m.opts.BridgeEnvJSON)
	}
	proc, err := runtime.StartDetached(hostBin, args, env, logPath)
	if err != nil {
		return err
	}
	start, _ := runtime.ProcessStartTime(proc.Pid)
	rec := runtime.ProcessRecord{
		Role: "host", Version: version, PID: proc.Pid, ProcessStart: start,
		Endpoint: apiURL, HostID: hostID, Args: args,
		StartedAt: runtime.NowUTC(), LogPath: logPath,
	}
	if err := m.paths.PinForProcess(rec); err != nil {
		m.logger.Warn("runtime host pin failed", "error", err)
	}
	// Wait briefly for early startup failure and host identity refresh.
	for i := 0; i < 20; i++ {
		if !runtime.ProcessAlive(proc.Pid, start) {
			m.paths.RemoveProcess("host")
			return fmt.Errorf("runtime: host exited during startup; see %s", logPath)
		}
		if i == 5 {
			runtime.RefreshEndpointHost(m.paths)
			if !m.opts.HostMode {
				runtime.RefreshEndpointHost(m.paths)
				if ep, err := runtime.ReadEndpoint(m.paths); err == nil {
					rec.HostID = ep.HostID
				}
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	m.mu.Lock()
	m.host = &rec
	m.mu.Unlock()
	return nil
}

// writeEndpoint is implemented below with concrete TLS paths.

func (m *Manager) stopRecord(rec runtime.ProcessRecord, timeout time.Duration) error {
	if rec.PID <= 0 {
		return nil
	}
	if !runtime.ProcessAlive(rec.PID, rec.ProcessStart) {
		return nil
	}
	return m.paths.StopProcess(rec, timeout)
}

func (m *Manager) stopAPI(timeout time.Duration) {
	m.mu.Lock()
	rec := m.api
	m.api = nil
	m.mu.Unlock()
	if rec != nil {
		_ = m.stopRecord(*rec, timeout)
	}
	m.paths.RemoveProcess("api")
}

func (m *Manager) stopHost(timeout time.Duration) {
	m.mu.Lock()
	rec := m.host
	m.host = nil
	m.mu.Unlock()
	if rec != nil {
		_ = m.stopRecord(*rec, timeout)
	}
	m.paths.RemoveProcess("host")
}

func (m *Manager) restartAPI(ctx context.Context, version string) error {
	if m.opts.HostMode {
		return errors.New("runtime: host mode has no local API to restart")
	}
	current := m.current()
	target := version
	if target == "" {
		target = current.APIVersion
	}
	if target == "" {
		target = m.currentVersion()
	}
	if target != current.APIVersion {
		if err := m.rejectCrossArchitectureTarget(target); err != nil {
			return err
		}
	}
	if _, err := m.paths.Manifest(target); err != nil && target != m.currentVersion() && target != m.opts.Version {
		return fmt.Errorf("runtime: version %s is not staged", target)
	}
	oldVersion := current.APIVersion
	oldPort := 0
	if ep, err := runtime.ReadEndpoint(m.paths); err == nil {
		if parsed, err := parsePort(ep.APIURL); err == nil {
			oldPort = parsed
		}
	}
	if target != oldVersion {
		current.APIVersion = target
		if err := m.paths.WriteCurrent(*current); err != nil {
			return err
		}
	}
	m.stopAPI(8 * time.Second)
	if err := m.startAPI(ctx, target, oldPort); err != nil {
		if oldVersion != "" && oldVersion != target {
			restore := m.current()
			restore.APIVersion = oldVersion
			_ = m.paths.WriteCurrent(*restore)
			_ = m.startAPI(ctx, oldVersion, oldPort)
		}
		return err
	}
	return nil
}

func (m *Manager) handoverHost(ctx context.Context, version string) error {
	current := m.current()
	target := version
	if target == "" {
		target = current.HostVersion
	}
	if target == "" {
		target = m.currentVersion()
	}
	if target != current.HostVersion {
		if err := m.rejectCrossArchitectureTarget(target); err != nil {
			return err
		}
	}
	if _, err := m.paths.Manifest(target); err != nil && target != m.currentVersion() && target != m.opts.Version {
		return fmt.Errorf("runtime: version %s is not staged", target)
	}
	oldVersion := current.HostVersion
	if target != oldVersion {
		current.HostVersion = target
		if err := m.paths.WriteCurrent(*current); err != nil {
			return err
		}
	}
	hostData := m.hostDataDir()
	quiesceCtx, quiesceCancel := context.WithTimeout(ctx, 3*time.Second)
	_ = host.QuiesceHost(quiesceCtx, hostData)
	quiesceCancel()
	time.Sleep(50 * time.Millisecond)
	m.stopHost(10 * time.Second)
	if err := m.startHost(ctx, target); err != nil {
		if oldVersion != "" && oldVersion != target {
			restore := m.current()
			restore.HostVersion = oldVersion
			_ = m.paths.WriteCurrent(*restore)
			_ = m.startHost(ctx, oldVersion)
		}
		return err
	}
	return nil
}

func (m *Manager) rejectCrossArchitectureTarget(version string) error {
	if runtime.IsCrossArchitectureDowngrade(version) && version != m.opts.Version {
		return fmt.Errorf("runtime: target %s is below the continuity architecture floor %s; use Stop & Quit, downgrade-prepare and the old installer instead of a silent downgrade", version, runtime.ArchitectureMinVersion)
	}
	return nil
}

func (m *Manager) applyVersion(ctx context.Context, version string) (any, error) {
	if strings.TrimSpace(version) == "" {
		available, _ := m.paths.Available()
		for v := range available {
			if version == "" || runtime.CompareSemver(v, version) > 0 {
				version = v
			}
		}
		if version == "" {
			return nil, errors.New("runtime: no staged version to apply")
		}
	}
	if err := m.rejectCrossArchitectureTarget(version); err != nil {
		return nil, err
	}
	manifest, err := m.paths.Manifest(version)
	if err != nil {
		return nil, fmt.Errorf("runtime: version %s is not staged: %w", version, err)
	}
	if err := validateManifest(manifest); err != nil {
		return nil, err
	}
	impact := m.restartImpact(version)
	previous, _ := m.paths.ReadCurrent()
	if _, err := m.paths.SetCurrentVersion(version); err != nil {
		return nil, err
	}
	if !m.opts.HostMode {
		if err := m.restartAPI(ctx, m.current().APIVersion); err != nil {
			if previous != nil {
				_ = m.paths.WriteCurrent(*previous)
				_ = m.startAPI(ctx, previous.APIVersion, 0)
			}
			return nil, fmt.Errorf("runtime: API apply failed: %w", err)
		}
	}
	if err := m.handoverHost(ctx, m.current().HostVersion); err != nil {
		if previous != nil {
			_ = m.paths.WriteCurrent(*previous)
			if !m.opts.HostMode {
				_ = m.restartAPI(ctx, previous.APIVersion)
			}
			_ = m.handoverHost(ctx, previous.HostVersion)
		}
		return nil, fmt.Errorf("runtime: host handover failed: %w", err)
	}
	// A successful apply satisfies any pending forced-update policy.
	if state, err := m.readUpdateState(); err == nil && state.TargetVersion != "" && runtime.CompareSemver(state.TargetVersion, version) <= 0 {
		cleared := state
		cleared.TargetVersion = ""
		cleared.Mandatory = false
		cleared.Deadline = time.Time{}
		cleared.Restricted = false
		cleared.BlockNewSessions = false
		cleared.BlockNewTurns = false
		cleared.Reason = ""
		cleared.UpdatedAt = runtime.NowUTC()
		_ = m.writeUpdateState(cleared)
	}
	_, _ = m.paths.GC()
	status, _ := m.Status(ctx)
	return map[string]any{"status": status, "impact": impact, "version": version}, nil
}

func validateManifest(manifest *runtime.Manifest) error {
	if manifest == nil {
		return errors.New("runtime: empty manifest")
	}
	overlap := func(r runtime.ProtocolRange, min, max int) bool {
		if r.Min == 0 && r.Max == 0 {
			return true
		}
		return r.Min <= max && min <= r.Max
	}
	if !overlap(manifest.HostProtocol, protocol.MinSupportedVersion, protocol.Version) {
		return fmt.Errorf("runtime: manifest host protocol %d-%d is incompatible with this runtime (%d-%d)",
			manifest.HostProtocol.Min, manifest.HostProtocol.Max, protocol.MinSupportedVersion, protocol.Version)
	}
	if !overlap(manifest.DaemonProtocol, runtime.DaemonProtocolVersion, runtime.DaemonProtocolVersion) {
		return fmt.Errorf("runtime: manifest daemon protocol %d-%d is incompatible with this runtime (%d)",
			manifest.DaemonProtocol.Min, manifest.DaemonProtocol.Max, runtime.DaemonProtocolVersion)
	}
	for _, name := range []string{"icode-api", "icodelet", "icode-sessiond"} {
		if _, ok := manifest.Components[name]; !ok {
			return fmt.Errorf("runtime: manifest is missing required component %s", name)
		}
	}
	return nil
}

func (m *Manager) rollback(ctx context.Context) error {
	previous, err := m.paths.PreviousCurrent()
	if err != nil {
		return err
	}
	if err := m.paths.WriteCurrent(*previous); err != nil {
		return err
	}
	if !m.opts.HostMode {
		if err := m.restartAPI(ctx, previous.APIVersion); err != nil {
			return err
		}
	}
	return m.handoverHost(ctx, previous.HostVersion)
}

func (m *Manager) preferDaemon(version string) error {
	if strings.TrimSpace(version) == "" {
		return errors.New("runtime: version is required")
	}
	if err := m.rejectCrossArchitectureTarget(version); err != nil {
		return err
	}
	if _, err := m.paths.ResolveComponentBinary(version, "icode-sessiond"); err != nil {
		return fmt.Errorf("runtime: daemon version %s is not staged: %w", version, err)
	}
	current := m.current()
	current.DaemonVersion = version
	return m.paths.WriteCurrent(*current)
}

func (m *Manager) stopAll(ctx context.Context, writeDesired bool) error {
	m.mu.Lock()
	m.stopping = true
	m.mu.Unlock()
	// Stop & Quit finalizes live sessions through the host before killing the
	// host process so durable rows are no longer reported live and a later
	// downgrade is allowed.
	quiesceCtx, quiesceCancel := context.WithTimeout(ctx, 3*time.Second)
	_ = host.QuiesceHost(quiesceCtx, m.hostDataDir())
	quiesceCancel()
	stopSessionsCtx, stopSessionsCancel := context.WithTimeout(ctx, 15*time.Second)
	if stopped, err := host.StopHostSessions(stopSessionsCtx, m.hostDataDir()); err != nil {
		m.logger.Warn("stop-and-quit stop sessions", "error", err)
	} else {
		m.logger.Info("stop-and-quit stopped sessions", "count", stopped)
	}
	stopSessionsCancel()
	m.stopHost(10 * time.Second)
	if !m.opts.HostMode {
		m.stopAPI(8 * time.Second)
	}
	_ = m.shutdownDaemonSlots(ctx)
	if writeDesired {
		_ = runtime.WriteJSONAtomic(m.paths.DesiredFile(), map[string]any{
			"stopped": true, "reason": "stop-all", "at": runtime.NowUTC(),
		})
		m.mu.Lock()
		m.desiredStop = true
		m.mu.Unlock()
	}
	return nil
}

func (m *Manager) shutdownDaemonSlots(ctx context.Context) error {
	slotsDir := filepath.Join(m.hostDataDir(), "sessiond", "slots")
	entries, err := os.ReadDir(slotsDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		path := filepath.Join(slotsDir, entry.Name())
		var reg sessiond.SlotRegistry
		if runtime.ReadJSON(path, &reg) != nil || reg.Endpoint == "" {
			continue
		}
		token := ""
		if data, err := os.ReadFile(reg.TokenFile); err == nil {
			token = strings.TrimSpace(string(data))
		}
		if token != "" && runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			client, _, err := sessiond.Dial(dialCtx, reg.Endpoint, sessiond.ClientOptions{
				Token: token, Client: "icode-runtime", ClientVersion: m.opts.Version,
				ProtocolMin: sessiond.ProtocolVersion, ProtocolMax: sessiond.ProtocolVersion,
			})
			if err == nil {
				_ = client.Shutdown(dialCtx)
				_ = client.Close()
			}
			cancel()
		}
		deadline := time.Now().Add(6 * time.Second)
		for time.Now().Before(deadline) && runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			time.Sleep(100 * time.Millisecond)
		}
		if runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			_ = m.paths.StopProcess(runtime.ProcessRecord{Role: "sessiond", PID: reg.PID, ProcessStart: reg.ProcessStart}, 3*time.Second)
		}
		_ = os.Remove(path)
		_ = os.Remove(reg.TokenFile)
		if reg.Endpoint != "" && goruntime.GOOS != "windows" {
			_ = os.Remove(reg.Endpoint)
		}
	}
	return nil
}

func (m *Manager) supervise(ctx context.Context) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	var lastAPIStart, lastHostStart time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-m.shutdownCh:
			return
		case <-ticker.C:
		}
		m.refreshUpdatePolicy()
		m.maybeIdle()
		if !m.opMu.TryLock() {
			continue
		}
		select {
		case <-m.shutdownCh:
			m.opMu.Unlock()
			return
		default:
		}
		m.mu.Lock()
		stopping := m.stopping || m.desiredStop
		api := m.api
		host := m.host
		m.mu.Unlock()
		if stopping {
			m.opMu.Unlock()
			continue
		}
		if !m.opts.HostMode && (api == nil || !runtime.ProcessAlive(api.PID, api.ProcessStart)) {
			if time.Since(lastAPIStart) > 3*time.Second {
				m.logger.Warn("runtime API exited; restarting")
				m.paths.RemoveProcess("api")
				if err := m.startAPI(ctx, m.currentVersion(), 0); err != nil {
					m.logger.Warn("runtime API restart failed", "error", err)
				}
				lastAPIStart = time.Now()
			}
		}
		if host == nil || !runtime.ProcessAlive(host.PID, host.ProcessStart) {
			if time.Since(lastHostStart) > 3*time.Second {
				m.logger.Warn("runtime host exited; restarting")
				m.paths.RemoveProcess("host")
				pendingMove := filepath.Join(m.paths.ProfileDir, "host-location.json.pending")
				if _, err := os.Stat(pendingMove); err == nil {
					if moveErr := m.runPendingStorageMove(ctx, pendingMove); moveErr != nil {
						m.logger.Error("runtime storage move failed", "error", moveErr)
					} else {
						m.hostData()
					}
				}
				if err := m.startHost(ctx, m.current().HostVersion); err != nil {
					m.logger.Warn("runtime host restart failed", "error", err)
				}
				lastHostStart = time.Now()
			}
		}
		if m.opts.HostMode {
			m.processUpgradeRequest(ctx)
		}
		m.opMu.Unlock()
	}
}

func (m *Manager) processUpgradeRequest(ctx context.Context) {
	requestPath := filepath.Join(m.paths.StateDir(), "upgrade-request.json")
	var req struct {
		TargetVersion string `json:"targetVersion"`
	}
	if runtime.ReadJSON(requestPath, &req) != nil || strings.TrimSpace(req.TargetVersion) == "" {
		return
	}
	_ = os.Remove(requestPath)
	_, err := m.applyVersion(ctx, req.TargetVersion)
	result := map[string]any{
		"ok": err == nil, "targetVersion": req.TargetVersion, "completedAt": runtime.NowUTC(),
	}
	if err != nil {
		result["error"] = err.Error()
	}
	_ = runtime.WriteJSONAtomic(filepath.Join(m.paths.StateDir(), "upgrade-result.json"), result)
	if err != nil {
		m.logger.Warn("remote upgrade request failed", "error", err, "target", req.TargetVersion)
	} else {
		m.logger.Info("remote upgrade request applied", "target", req.TargetVersion)
	}
}

func (m *Manager) runPendingStorageMove(ctx context.Context, pendingFile string) error {
	hostBin := m.resolveBinary("icodelet", m.current().HostVersion, m.opts.HostBin)
	if hostBin == "" {
		return errors.New("runtime: icodelet binary not found for storage move")
	}
	runCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(runCtx, hostBin, "storage-move", "--pending-file", pendingFile)
	logPath := filepath.Join(m.paths.LogsDir(), "storage-move.log")
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		return err
	}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	err = cmd.Run()
	_ = logFile.Close()
	if err != nil {
		return fmt.Errorf("storage-move: %w (see %s)", err, logPath)
	}
	m.hostData()
	return nil
}

func (m *Manager) maybeIdle() {
	if m.opts.IdleTimeout <= 0 {
		return
	}
	m.mu.Lock()
	last := m.lastActive
	stopping := m.stopping || m.desiredStop
	m.mu.Unlock()
	if stopping || time.Since(last) < m.opts.IdleTimeout {
		return
	}
	if len(runtime.LiveSessionsFromHostDB(m.hostDataDir())) > 0 {
		return
	}
	if !m.opMu.TryLock() {
		return
	}
	defer m.opMu.Unlock()
	// Re-check while holding the operation lock.
	m.mu.Lock()
	last = m.lastActive
	m.mu.Unlock()
	if time.Since(last) < m.opts.IdleTimeout || len(runtime.LiveSessionsFromHostDB(m.hostDataDir())) > 0 {
		return
	}
	m.logger.Info("runtime idle; stopping API/host and exiting manager")
	m.stopHost(8 * time.Second)
	m.stopAPI(8 * time.Second)
	m.shutdown("idle")
}

func (m *Manager) runtimeRunning() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.api != nil && runtime.ProcessAlive(m.api.PID, m.api.ProcessStart) {
		return true
	}
	if m.host != nil && runtime.ProcessAlive(m.host.PID, m.host.ProcessStart) {
		return true
	}
	return len(m.listSlots()) > 0
}

func (m *Manager) listSlots() []runtime.SlotStatus {
	slotsDir := filepath.Join(m.hostDataDir(), "sessiond", "slots")
	entries, err := os.ReadDir(slotsDir)
	if err != nil {
		return nil
	}
	var out []runtime.SlotStatus
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		var reg sessiond.SlotRegistry
		if runtime.ReadJSON(filepath.Join(slotsDir, entry.Name()), &reg) != nil {
			continue
		}
		if !runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			continue
		}
		out = append(out, runtime.SlotStatus{
			SlotID: reg.SlotID, Version: reg.Version, PID: reg.PID, Endpoint: reg.Endpoint,
			ProtocolMin: reg.ProtocolMin, ProtocolMax: reg.ProtocolMax,
			SessionCount: reg.SessionCount, Capabilities: reg.Capabilities, StartedAt: reg.StartedAt,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SlotID < out[j].SlotID })
	return out
}

// Status returns the aggregated runtime status.
func (m *Manager) Status(ctx context.Context) (runtime.Status, error) {
	status := runtime.Status{
		Version: m.opts.Version, RuntimeRoot: m.paths.RuntimeRoot,
		ProfileDir: m.paths.ProfileDir, ManagerPID: os.Getpid(),
	}
	if start, err := runtime.ProcessStartTime(os.Getpid()); err == nil {
		status.ManagerStart = start
	}
	if endpoint, err := runtime.ReadEndpoint(m.paths); err == nil {
		status.Endpoint = endpoint
	}
	if current, err := m.paths.ReadCurrent(); err == nil {
		status.Current = current
	}
	if procs, err := m.paths.LoadProcesses(); err == nil {
		status.Processes = procs
	}
	status.Slots = m.listSlots()
	if available, err := m.paths.Available(); err == nil {
		for version := range available {
			status.Available = append(status.Available, version)
		}
		sort.Slice(status.Available, func(i, j int) bool {
			return runtime.CompareSemver(status.Available[i], status.Available[j]) < 0
		})
	}
	if state, err := m.readUpdateState(); err == nil && state.TargetVersion != "" {
		status.Update = &state
	}
	if continuity, err := runtime.ReadContinuity(m.paths); err == nil {
		status.Continuity = continuity
	}
	status.LoginStart = runtime.ReadLoginStartSetting(m.paths).LoginStart
	if !m.opts.HostMode {
		status.APIHealthy = m.apiHealthy(ctx)
	}
	m.mu.Lock()
	status.HostOnline = m.host != nil && runtime.ProcessAlive(m.host.PID, m.host.ProcessStart)
	status.DesiredStopped = m.desiredStop
	m.mu.Unlock()
	status.RunningSessions = len(runtime.LiveSessionsFromHostDB(m.hostDataDir()))
	if _, err := os.Stat(m.paths.DesiredFile()); err == nil {
		status.DesiredStopped = true
	}
	return status, nil
}

func (m *Manager) restartImpact(target string) runtime.RestartImpact {
	current := m.current()
	impact := runtime.RestartImpact{
		UI:             runtime.ImpactAction{Action: "restart", ExpectedReconnectMS: 1200},
		Runtime:        runtime.ImpactRuntime{Current: current.APIVersion, Staged: target, Daemon: current.DaemonVersion},
		Host:           runtime.ImpactHost{FromVersion: current.HostVersion, ToVersion: target, Action: "handover"},
		CanApplyNoStop: true,
		Sessions:       runtime.LiveSessionsFromHostDB(m.hostDataDir()),
	}
	if target != "" && target == current.APIVersion && target == current.HostVersion {
		impact.UI.Action = "none"
		impact.Host.Action = "none"
		impact.CanApplyNoStop = true
	} else if target != "" {
		impact.Runtime.Staged = target
		impact.Host.ToVersion = target
	}
	if len(impact.Sessions) > 0 {
		impact.Warnings = append(impact.Warnings, "Live sessions keep running on their current session-owner slot; new sessions use the updated runtime.")
	}
	return impact
}

func (m *Manager) setUpdatePolicy(p UpdatePolicyParams) (runtime.UpdateState, error) {
	if p.Clear {
		state := runtime.UpdateState{UpdatedAt: runtime.NowUTC()}
		return state, m.writeUpdateState(state)
	}
	state := runtime.UpdateState{
		TargetVersion: strings.TrimSpace(p.TargetVersion),
		Mandatory:     p.Mandatory,
		Reason:        p.Reason,
		UpdatedAt:     runtime.NowUTC(),
	}
	if p.Deadline != nil {
		state.Deadline = p.Deadline.UTC()
	}
	if state.Mandatory && !state.Deadline.IsZero() && !time.Now().UTC().Before(state.Deadline) {
		state.Restricted = true
		state.BlockNewSessions = true
		state.BlockNewTurns = true
	}
	if p.BlockNewSessions != nil {
		state.BlockNewSessions = *p.BlockNewSessions
	}
	if p.BlockNewTurns != nil {
		state.BlockNewTurns = *p.BlockNewTurns
	}
	if state.BlockNewSessions || state.BlockNewTurns {
		state.Restricted = true
	}
	return state, m.writeUpdateState(state)
}

func (m *Manager) readUpdateState() (runtime.UpdateState, error) {
	var state runtime.UpdateState
	err := runtime.ReadJSON(m.paths.UpdateFile(), &state)
	return state, err
}

func (m *Manager) writeUpdateState(state runtime.UpdateState) error {
	state.UpdatedAt = runtime.NowUTC()
	return runtime.WriteJSONAtomic(m.paths.UpdateFile(), state)
}

func (m *Manager) refreshUpdatePolicy() {
	state, err := m.readUpdateState()
	if err != nil || !state.Mandatory || state.Deadline.IsZero() {
		return
	}
	if state.Restricted && state.BlockNewSessions && state.BlockNewTurns {
		return
	}
	if !time.Now().UTC().Before(state.Deadline) {
		state.Restricted = true
		state.BlockNewSessions = true
		state.BlockNewTurns = true
		state.UpdatedAt = runtime.NowUTC()
		if err := m.writeUpdateState(state); err != nil {
			m.logger.Warn("update policy deadline write failed", "error", err)
		}
	}
}

func (m *Manager) apiHealthy(ctx context.Context) bool {
	endpoint, err := runtime.ReadEndpoint(m.paths)
	if err != nil || endpoint == nil || endpoint.APIURL == "" {
		return false
	}
	client, err := tlsHTTPClient(endpoint.CAPath)
	if err != nil {
		return false
	}
	reqCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, strings.TrimRight(endpoint.APIURL, "/")+"/v1/meta", nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func (m *Manager) waitAPIHealthy(ctx context.Context, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if m.apiHealthy(ctx) {
			return nil
		}
		time.Sleep(150 * time.Millisecond)
	}
	return errors.New("runtime: API did not become healthy in time")
}

func tlsHTTPClient(caPath string) (*http.Client, error) {
	data, err := os.ReadFile(caPath)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(data) {
		return nil, errors.New("runtime: invalid CA PEM")
	}
	return &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}}, nil
}

func mintEnrollmentToken(apiBin, profileDir string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, apiBin, "enrollment-token", "--data-dir", profileDir)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("runtime: mint enrollment token: %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	token := strings.TrimSpace(string(out))
	if token == "" {
		return "", errors.New("runtime: enrollment token output was empty")
	}
	return token, nil
}

func enrollHost(hostBin, apiURL, caPath, token, hostData, name string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, hostBin, "enroll",
		"--api", apiURL, "--api-ca", caPath, "--token", token,
		"--name", name, "--data-dir", hostData)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if _, err := cmd.Output(); err != nil {
		return fmt.Errorf("runtime: local host enrollment: %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func updateHostAPIURL(hostConfig, apiURL string) error {
	raw, err := os.ReadFile(hostConfig)
	if err != nil {
		return err
	}
	var value map[string]any
	if err := json.Unmarshal(raw, &value); err != nil {
		return err
	}
	value["apiUrl"] = apiURL
	if _, ok := value["hostId"]; ok {
		// preserve identity fields
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return runtime.WriteFileAtomic(hostConfig, append(data, '\n'), 0o600)
}

func parsePort(apiURL string) (int, error) {
	u, err := neturlParse(apiURL)
	if err != nil {
		return 0, err
	}
	return u, nil
}

func neturlParse(raw string) (int, error) {
	hostPort := raw
	if i := strings.Index(hostPort, "://"); i >= 0 {
		hostPort = hostPort[i+3:]
	}
	if i := strings.IndexAny(hostPort, "/"); i >= 0 {
		hostPort = hostPort[:i]
	}
	_, portStr, err := net.SplitHostPort(hostPort)
	if err != nil {
		return 0, err
	}
	var port int
	_, err = fmt.Sscanf(portStr, "%d", &port)
	return port, err
}

// Option helper for callers building paths.
func ResolvePaths(profileDir, runtimeRoot string) runtime.Paths {
	return runtime.ResolvePaths(profileDir, runtimeRoot)
}
