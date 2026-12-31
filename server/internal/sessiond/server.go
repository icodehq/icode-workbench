package sessiond

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/agentbridge"
	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

const (
	defaultIdleTimeout = 5 * time.Minute
	defaultSpoolBytes  = int64(64 << 20)
	maxFrameBytes      = 8 << 20
)

// Options configures one sessiondaemon slot.
type Options struct {
	HostDataDir   string
	RuntimeRoot   string
	SlotID        string
	Version       string
	ProtocolMin   int
	ProtocolMax   int
	IdleTimeout   time.Duration
	SpoolMaxBytes int64
	BridgeCommand []string
	BridgeEnv     []string
	ActivityRoot  string
	Logger        *slog.Logger
}

// SlotRegistry is the on-disk slot discovery record.
type SlotRegistry struct {
	SlotID       string    `json:"slotId"`
	Version      string    `json:"version"`
	PID          int       `json:"pid"`
	ProcessStart string    `json:"processStart"`
	ProtocolMin  int       `json:"protocolMin"`
	ProtocolMax  int       `json:"protocolMax"`
	Capabilities []string  `json:"capabilities"`
	Endpoint     string    `json:"endpoint"`
	TokenFile    string    `json:"tokenFile"`
	HostID       string    `json:"hostId,omitempty"`
	SessionCount int       `json:"sessionCount"`
	StartedAt    time.Time `json:"startedAt"`
	RunDir       string    `json:"runDir,omitempty"`
}

// SlotRegistryPath returns the registry file for a slot.
func SlotRegistryPath(hostData, slotID string) string {
	return filepath.Join(hostData, "sessiond", "slots", slotID+".json")
}

// SlotTokenPath returns the auth token file for a slot.
func SlotTokenPath(hostData, slotID string) string {
	return filepath.Join(hostData, "sessiond", "slots", slotID+".token")
}

// SlotSocketAddress returns the local IPC address for a slot. The path is kept
// short on Unix to avoid macOS sun_path limits; Windows maps logical names to
// named pipes in localipc.Path.
func SlotSocketAddress(runtimeRoot, hostData, slotID, runDir string) string {
	sum := sha256.Sum256([]byte(hostData))
	short := hex.EncodeToString(sum[:])[:8]
	slotSum := sha256.Sum256([]byte(slotID))
	shortSlot := hex.EncodeToString(slotSum[:])[:8]
	if len(runDir) == 0 {
		runDir = filepath.Join(runtimeRoot, "run")
	}
	if goruntime.GOOS == "windows" {
		return localipc.Path(fmt.Sprintf("icode-sessiond-%s-%s", short, shortSlot))
	}
	// Unix domain sockets are limited to ~104-108 bytes including the path.
	// Keep the socket name short and fall back to a per-user temp directory
	// when the runtime root is deep (CI temp dirs, relocated profiles).
	candidate := filepath.Join(runDir, fmt.Sprintf("sd-%s-%s.sock", short, slotID))
	if len(candidate) <= 100 {
		return candidate
	}
	fallbackDir := filepath.Join(os.TempDir(), fmt.Sprintf("icode-sd-%d", os.Getuid()))
	return filepath.Join(fallbackDir, fmt.Sprintf("s-%s-%s.sock", short, shortSlot))
}

// Daemon is one session owner slot process.
type Daemon struct {
	opts   Options
	logger *slog.Logger

	mu       sync.Mutex
	address  string
	token    string
	registry SlotRegistry
	clients  map[*conn]struct{}
	closed   bool

	// registryMu serializes registry writes with shutdown cleanup so an
	// exiting terminal/chat cannot recreate the slot registry after removal.
	registryMu   sync.Mutex
	shuttingDown bool

	sessionsMu  sync.Mutex
	terminals   map[string]*terminalSession
	chats       map[string]*chatSession
	leaseOwners map[string]leaseOwner

	pty         *ptyx.Manager
	chatRuntime *agentbridge.Supervisor
	activity    *activity.Service

	listener     net.Listener
	idleTimer    *time.Timer
	shutdownCh   chan struct{}
	shutdownDone chan struct{}
	shutdownOnce sync.Once
}

func New(opts Options) (*Daemon, error) {
	if strings.TrimSpace(opts.HostDataDir) == "" || !filepath.IsAbs(opts.HostDataDir) {
		return nil, errors.New("sessiond: absolute HostDataDir is required")
	}
	if opts.RuntimeRoot == "" {
		opts.RuntimeRoot = runtime.DefaultRuntimeRoot()
	}
	if opts.SlotID == "" {
		opts.SlotID = "slot_" + randomHex(6)
	}
	if opts.Version == "" {
		opts.Version = "dev"
	}
	if opts.ProtocolMin == 0 {
		opts.ProtocolMin = ProtocolVersion
	}
	if opts.ProtocolMax == 0 {
		opts.ProtocolMax = ProtocolVersion
	}
	if opts.IdleTimeout == 0 {
		opts.IdleTimeout = defaultIdleTimeout
	}
	if opts.SpoolMaxBytes <= 0 {
		opts.SpoolMaxBytes = defaultSpoolBytes
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	if opts.ActivityRoot == "" {
		opts.ActivityRoot = filepath.Join(opts.HostDataDir, "activity", opts.SlotID)
	}
	d := &Daemon{
		opts: opts, logger: logger,
		clients:      make(map[*conn]struct{}),
		terminals:    make(map[string]*terminalSession),
		chats:        make(map[string]*chatSession),
		leaseOwners:  make(map[string]leaseOwner),
		pty:          ptyx.NewManager(ptyx.ManagerOptions{MaxSessions: 128}),
		shutdownCh:   make(chan struct{}),
		shutdownDone: make(chan struct{}),
	}
	if len(opts.BridgeCommand) > 0 {
		d.chatRuntime = agentbridge.New(agentbridge.Options{
			Command: opts.BridgeCommand, Env: opts.BridgeEnv, Logger: logger,
		})
	}
	activityService, err := activity.New(activity.Options{
		Root: opts.ActivityRoot,
		OnTransition: func(t activity.Transition) {
			d.broadcast(NotifyActivity, ActivityNotification{
				SessionID: t.SessionID, IncarnationID: t.IncarnationID,
				Harness: d.sessionHarness(t.SessionID),
				Summary: t.Next, ClaudeSessionID: t.HarnessSessionID,
			})
		},
	})
	if err != nil {
		return nil, err
	}
	d.activity = activityService
	return d, nil
}

func randomHex(bytes int) string {
	buf := make([]byte, bytes)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func (d *Daemon) ActivityRoot() string { return d.opts.ActivityRoot }

// Start binds the local listener, writes the slot registry and serves until
// ctx is cancelled or shutdown is requested.
func (d *Daemon) Start(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := os.MkdirAll(filepath.Join(d.opts.HostDataDir, "sessiond", "slots"), 0o700); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(d.opts.HostDataDir, "sessiond", "spool", d.opts.SlotID), 0o700); err != nil {
		return err
	}
	if err := d.activity.Start(ctx); err != nil {
		// Activity ingress is optional for session ownership; keep serving with
		// a warning per the existing session behavior.
		d.logger.Warn("sessiond activity ingress unavailable", "error", err)
	}
	runDir := filepath.Join(d.opts.RuntimeRoot, "run")
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		return err
	}
	address := SlotSocketAddress(d.opts.RuntimeRoot, d.opts.HostDataDir, d.opts.SlotID, runDir)
	if dir := filepath.Dir(address); goruntime.GOOS != "windows" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	d.mu.Lock()
	d.address = address
	d.token = randomHex(24)
	d.mu.Unlock()
	tokenPath := SlotTokenPath(d.opts.HostDataDir, d.opts.SlotID)
	if err := runtime.WriteFileAtomic(tokenPath, []byte(d.token+"\n"), 0o600); err != nil {
		return err
	}
	ln, err := localipc.Listen(address)
	if err != nil {
		return err
	}
	d.listener = ln
	start := runtime.NowUTC()
	startTime, _ := runtime.ProcessStartTime(os.Getpid())
	registry := SlotRegistry{
		SlotID: d.opts.SlotID, Version: d.opts.Version, PID: os.Getpid(),
		ProcessStart: startTime, ProtocolMin: d.opts.ProtocolMin, ProtocolMax: d.opts.ProtocolMax,
		Capabilities: append([]string(nil), Capabilities...), Endpoint: address,
		TokenFile: tokenPath, StartedAt: start, RunDir: runDir,
	}
	d.mu.Lock()
	d.registry = registry
	d.mu.Unlock()
	if err := d.writeRegistry(); err != nil {
		_ = ln.Close()
		return err
	}
	d.scheduleIdle()
	d.logger.Info("sessiond slot started", "slot", d.opts.SlotID, "version", d.opts.Version, "endpoint", address, "pid", os.Getpid())
	go func() {
		select {
		case <-ctx.Done():
			d.shutdown("context cancelled")
		case <-d.shutdownCh:
		}
	}()
	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-d.shutdownCh:
				<-d.shutdownDone
				return nil
			default:
			}
			if errors.Is(err, net.ErrClosed) || errors.Is(err, localipc.ErrClosed) {
				<-d.shutdownDone
				return nil
			}
			d.logger.Warn("sessiond accept failed", "error", err)
			time.Sleep(20 * time.Millisecond)
			continue
		}
		if !localipc.PeerAllowed(conn) {
			_ = conn.Close()
			d.logger.Warn("sessiond rejected peer with different uid")
			continue
		}
		c := newConn(d, conn)
		d.mu.Lock()
		d.clients[c] = struct{}{}
		d.mu.Unlock()
		go c.serve()
	}
}

func (d *Daemon) writeRegistry() error {
	d.registryMu.Lock()
	defer d.registryMu.Unlock()
	if d.shuttingDown {
		return nil
	}
	d.sessionsMu.Lock()
	active := len(d.terminals)
	for _, chat := range d.chats {
		chat.mu.Lock()
		if !chat.closed || len(chat.events) > 0 {
			active++
		}
		chat.mu.Unlock()
	}
	d.sessionsMu.Unlock()
	d.mu.Lock()
	reg := d.registry
	d.mu.Unlock()
	reg.SessionCount = active
	path := SlotRegistryPath(d.opts.HostDataDir, reg.SlotID)
	return runtime.WriteJSONAtomic(path, reg)
}

func (d *Daemon) scheduleIdle() {
	if d.opts.IdleTimeout <= 0 {
		return
	}
	d.mu.Lock()
	if d.idleTimer != nil {
		d.idleTimer.Stop()
	}
	d.idleTimer = time.AfterFunc(d.opts.IdleTimeout, func() {
		d.sessionsMu.Lock()
		active := len(d.terminals)
		for _, chat := range d.chats {
			chat.mu.Lock()
			if !chat.closed || len(chat.events) > 0 {
				active++
			}
			chat.mu.Unlock()
		}
		d.sessionsMu.Unlock()
		if active == 0 {
			d.logger.Info("sessiond slot idle; exiting")
			d.shutdown("idle")
		}
	})
	d.mu.Unlock()
}

func (d *Daemon) shutdown(reason string) {
	d.shutdownOnce.Do(func() {
		d.logger.Info("sessiond shutting down", "slot", d.opts.SlotID, "reason", reason)
		close(d.shutdownCh)
		d.registryMu.Lock()
		d.shuttingDown = true
		d.registryMu.Unlock()
		d.mu.Lock()
		clients := make([]*conn, 0, len(d.clients))
		for c := range d.clients {
			clients = append(clients, c)
		}
		d.mu.Unlock()
		d.sessionsMu.Lock()
		terminals := make([]*terminalSession, 0, len(d.terminals))
		for _, t := range d.terminals {
			terminals = append(terminals, t)
		}
		chats := make([]*chatSession, 0, len(d.chats))
		for _, c := range d.chats {
			chats = append(chats, c)
		}
		d.sessionsMu.Unlock()
		for _, t := range terminals {
			t.stop(true)
		}
		for _, c := range chats {
			_ = c.stop(context.Background(), true)
		}
		for _, c := range clients {
			c.close()
		}
		if d.listener != nil {
			_ = d.listener.Close()
		}
		if d.chatRuntime != nil {
			_ = d.chatRuntime.Close(context.Background())
		}
		_ = d.activity.Close()
		d.registryMu.Lock()
		_ = os.Remove(SlotRegistryPath(d.opts.HostDataDir, d.opts.SlotID))
		d.registryMu.Unlock()
		_ = os.Remove(SlotTokenPath(d.opts.HostDataDir, d.opts.SlotID))
		_ = os.RemoveAll(filepath.Join(d.opts.HostDataDir, "sessiond", "spool", d.opts.SlotID))
		if d.address != "" && goruntime.GOOS != "windows" {
			_ = os.Remove(d.address)
		}
		close(d.shutdownDone)
	})
}

type conn struct {
	d      *Daemon
	net    net.Conn
	mu     sync.Mutex
	authed bool
	writer *bufio.Writer
	closed bool
}

func newConn(d *Daemon, netConn net.Conn) *conn {
	return &conn{d: d, net: netConn, writer: bufio.NewWriter(netConn)}
}

func (c *conn) close() {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	c.mu.Unlock()
	_ = c.net.Close()
	c.d.mu.Lock()
	delete(c.d.clients, c)
	c.d.mu.Unlock()
	// A killed host never sends pty.lease release; release terminal leases
	// owned by this connection so the next host/client can type.
	c.d.releaseLeasesForConn(c)
}

type leaseOwner struct {
	conn     *conn
	clientID string
}

func terminalLeaseKey(sessionID, incarnationID string) string {
	return sessionID + "\x00" + incarnationID
}

func (d *Daemon) setLeaseOwner(sessionID, incarnationID string, c *conn, clientID string) {
	d.mu.Lock()
	d.leaseOwners[terminalLeaseKey(sessionID, incarnationID)] = leaseOwner{conn: c, clientID: clientID}
	d.mu.Unlock()
}

func (d *Daemon) clearLeaseOwner(sessionID, incarnationID string, c *conn) {
	d.mu.Lock()
	key := terminalLeaseKey(sessionID, incarnationID)
	if owner, ok := d.leaseOwners[key]; ok && owner.conn == c {
		delete(d.leaseOwners, key)
	}
	d.mu.Unlock()
}

func (d *Daemon) releaseLeasesForConn(c *conn) {
	type released struct {
		sessionID, incarnationID, clientID string
	}
	var refs []released
	d.mu.Lock()
	for key, owner := range d.leaseOwners {
		if owner.conn != c {
			continue
		}
		delete(d.leaseOwners, key)
		if sessionID, incarnationID, ok := strings.Cut(key, "\x00"); ok {
			refs = append(refs, released{sessionID: sessionID, incarnationID: incarnationID, clientID: owner.clientID})
		}
	}
	d.mu.Unlock()
	for _, ref := range refs {
		t, err := d.getTerminal(ref.sessionID, ref.incarnationID)
		if err != nil {
			continue
		}
		t.pty.ReleaseInput(ref.clientID)
	}
}

func (c *conn) sendFrame(method string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if len(data) > maxFrameBytes {
		return fmt.Errorf("sessiond: frame too large")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return errors.New("connection closed")
	}
	if _, err := c.writer.Write(append(data, '\n')); err != nil {
		return err
	}
	return c.writer.Flush()
}

func (c *conn) sendResponse(resp Response) error {
	// Response uses the same envelope fields as requests; send directly.
	return c.sendFrame("", resp)
}

func (c *conn) sendNotification(method string, params any) error {
	return c.sendFrame("", Notification{Method: method, Params: mustJSON(params)})
}

func mustJSON(value any) json.RawMessage {
	data, _ := json.Marshal(value)
	return data
}

func (c *conn) serve() {
	defer c.close()
	scanner := bufio.NewScanner(c.net)
	scanner.Buffer(make([]byte, 64*1024), maxFrameBytes+1)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var req Request
		if err := json.Unmarshal(line, &req); err != nil {
			_ = c.sendFrame("", Response{Error: protocol.Errorf("invalid_request", "invalid JSON frame")})
			continue
		}
		go c.handle(req)
	}
}

func (c *conn) handle(req Request) {
	var result any
	var err error
	if req.Method != MethodHello && !c.isAuthed() {
		_ = c.sendFrame("", Response{ID: req.ID, Error: protocol.Errorf("unauthorized", "daemon.hello is required first")})
		return
	}
	switch req.Method {
	case MethodHello:
		result, err = c.hello(req.Params)
	case MethodPing:
		result = map[string]any{"ok": true, "time": time.Now().UTC()}
	case MethodShutdown:
		_ = c.sendFrame("", Response{ID: req.ID, Result: mustJSON(map[string]any{"ok": true})})
		go c.d.shutdown("rpc")
		return
	case MethodSessionList:
		result = c.d.listSessions()
	case MethodSessionSpawn:
		result, err = c.d.spawn(req.Params)
	case MethodSessionAttach:
		result, err = c.d.attach(req.Params)
	case MethodSessionAck:
		err = c.d.ack(req.Params)
	case MethodSessionCommit:
		err = c.d.commit(req.Params)
	case MethodSessionDetach:
		result = map[string]any{"ok": true}
	case MethodSessionStop:
		result, err = c.d.stopSession(req.Params)
	case MethodSessionRemove:
		result, err = c.d.removeSession(req.Params)
	case MethodPTYAttach:
		result, err = c.d.ptyAttach(req.Params)
	case MethodPTYInput:
		err = c.d.ptyInput(req.Params)
	case MethodPTYResize:
		err = c.d.ptyResize(req.Params)
	case MethodPTYLease:
		result, err = c.d.ptyLease(req.Params, c)
	case MethodChatAdapters:
		result, err = c.d.chatAdapters(req.Params)
	case MethodChatPrompt:
		err = c.d.chatPrompt(req.Params)
	case MethodChatSteer:
		err = c.d.chatSteer(req.Params)
	case MethodChatCancel:
		err = c.d.chatCancel(req.Params)
	case MethodChatRespond:
		result, err = c.d.chatRespond(req.Params)
	case MethodChatCommands:
		result, err = c.d.chatCommands(req.Params)
	case MethodChatSetPermissionMode:
		result, err = c.d.chatSetPermission(req.Params)
	case MethodChatStopBackground:
		err = c.d.chatStopBackground(req.Params)
	case MethodActivityAck:
		err = c.d.activityAck(req.Params)
	default:
		err = protocol.Errorf("unsupported_method", "unknown method: "+req.Method)
	}
	resp := Response{ID: req.ID}
	if err != nil {
		if rpc, ok := err.(*protocol.RPCError); ok {
			resp.Error = rpc
		} else {
			resp.Error = protocol.Errorf("sessiond_error", err.Error())
		}
	} else if result != nil {
		resp.Result = mustJSON(result)
	}
	_ = c.sendFrame("", resp)
}

func (c *conn) isAuthed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.authed
}

func (c *conn) hello(raw json.RawMessage) (any, error) {
	var params HelloParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid hello")
	}
	if params.Token == "" || subtle.ConstantTimeCompare([]byte(params.Token), []byte(c.d.token)) != 1 {
		return nil, protocol.Errorf("unauthorized", "invalid daemon token")
	}
	clientMin, clientMax := params.ProtocolMin, params.ProtocolMax
	if clientMin == 0 && clientMax == 0 {
		clientMin, clientMax = ProtocolVersion, ProtocolVersion
	}
	low := clientMin
	if c.d.opts.ProtocolMin > low {
		low = c.d.opts.ProtocolMin
	}
	high := clientMax
	if c.d.opts.ProtocolMax < high {
		high = c.d.opts.ProtocolMax
	}
	if low > high {
		return nil, protocol.Errorf("unsupported_protocol",
			fmt.Sprintf("host supports %d-%d, daemon supports %d-%d", clientMin, clientMax, c.d.opts.ProtocolMin, c.d.opts.ProtocolMax))
	}
	c.mu.Lock()
	c.authed = true
	c.mu.Unlock()
	return HelloResult{
		SlotID: c.d.opts.SlotID, DaemonVersion: c.d.opts.Version,
		Protocol: high, ProtocolMin: c.d.opts.ProtocolMin, ProtocolMax: c.d.opts.ProtocolMax,
		Capabilities: append([]string(nil), Capabilities...),
		Sessions:     c.d.listSessions(),
		Spool:        SpoolLimits{MaxBytesPerSession: c.d.opts.SpoolMaxBytes},
	}, nil
}

func (d *Daemon) broadcast(method string, params any) {
	data := mustJSON(params)
	d.mu.Lock()
	clients := make([]*conn, 0, len(d.clients))
	for c := range d.clients {
		clients = append(clients, c)
	}
	d.mu.Unlock()
	for _, c := range clients {
		if !c.isAuthed() {
			continue
		}
		_ = c.sendNotification(method, json.RawMessage(data))
	}
}

func (d *Daemon) listSessions() []SessionInfo {
	var out []SessionInfo
	d.sessionsMu.Lock()
	terminals := make([]*terminalSession, 0, len(d.terminals))
	for _, t := range d.terminals {
		terminals = append(terminals, t)
	}
	chats := make([]*chatSession, 0, len(d.chats))
	for _, c := range d.chats {
		chats = append(chats, c)
	}
	d.sessionsMu.Unlock()
	for _, t := range terminals {
		out = append(out, t.info())
	}
	for _, c := range chats {
		out = append(out, c.info())
	}
	return out
}

func (d *Daemon) sessionHarness(sessionID string) string {
	d.sessionsMu.Lock()
	t := d.terminals[sessionID]
	c := d.chats[sessionID]
	d.sessionsMu.Unlock()
	if t != nil {
		return t.harness
	}
	if c != nil {
		return c.harness
	}
	return ""
}

func (d *Daemon) activitySummary(sessionID string) *activity.Summary {
	if d.activity == nil {
		return nil
	}
	summary := d.activity.Get(sessionID)
	if summary.State == "" && summary.Since == 0 && !summary.Unread && summary.Prompt == nil && summary.Message == nil && summary.ToolName == nil && summary.AttentionKind == nil {
		return nil
	}
	return &summary
}

func (d *Daemon) getTerminal(sessionID, incarnationID string) (*terminalSession, error) {
	d.sessionsMu.Lock()
	t := d.terminals[sessionID]
	d.sessionsMu.Unlock()
	if t == nil || (incarnationID != "" && t.incarnationID != incarnationID) {
		return nil, protocol.Errorf("session_not_found", "terminal session not found in this slot")
	}
	return t, nil
}

func (d *Daemon) getChat(sessionID, incarnationID string) (*chatSession, error) {
	d.sessionsMu.Lock()
	c := d.chats[sessionID]
	d.sessionsMu.Unlock()
	if c == nil || (incarnationID != "" && c.incarnationID != incarnationID) {
		return nil, protocol.Errorf("session_not_found", "chat session not found in this slot")
	}
	return c, nil
}

func (d *Daemon) spawn(raw json.RawMessage) (any, error) {
	var params SpawnParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid session.spawn params")
	}
	if params.SessionID == "" || params.IncarnationID == "" {
		return nil, protocol.InvalidParamsError("session and incarnation are required")
	}
	switch params.Kind {
	case "terminal", "shell":
		if params.Terminal == nil {
			return nil, protocol.InvalidParamsError("terminal spec is required")
		}
		t, err := d.spawnTerminal(params)
		if err != nil {
			return nil, err
		}
		_ = d.writeRegistry()
		d.scheduleIdle()
		return SpawnResult{RuntimeID: t.runtimeID, PID: t.info().PID}, nil
	case "chat":
		if params.Chat == nil {
			return nil, protocol.InvalidParamsError("chat spec is required")
		}
		c, err := d.spawnChat(params)
		if err != nil {
			return nil, err
		}
		_ = d.writeRegistry()
		d.scheduleIdle()
		return SpawnResult{RuntimeID: c.runtimeID, ProviderHandle: c.providerHandleValue()}, nil
	default:
		return nil, protocol.InvalidParamsError("unknown session kind: " + params.Kind)
	}
}

func (d *Daemon) attach(raw json.RawMessage) (any, error) {
	var params AttachParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid session.attach params")
	}
	d.sessionsMu.Lock()
	t := d.terminals[params.SessionID]
	c := d.chats[params.SessionID]
	d.sessionsMu.Unlock()
	if t != nil && (params.IncarnationID == "" || t.incarnationID == params.IncarnationID) {
		return t.attach(params.SinceSeq), nil
	}
	if c != nil && (params.IncarnationID == "" || c.incarnationID == params.IncarnationID) {
		return c.attach(params.SinceSeq), nil
	}
	return nil, protocol.Errorf("session_not_found", "session not found in this slot")
}

func (d *Daemon) ack(raw json.RawMessage) error {
	var params AckParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid session.ack params")
	}
	c, err := d.getChat(params.SessionID, params.IncarnationID)
	if err != nil {
		// Terminal acks are harmless no-ops.
		d.sessionsMu.Lock()
		_, ok := d.terminals[params.SessionID]
		d.sessionsMu.Unlock()
		if ok {
			return nil
		}
		return nil
	}
	return c.ack(params.ThroughSeq)
}

func (d *Daemon) commit(raw json.RawMessage) error {
	return d.ack(raw)
}

func (d *Daemon) stopSession(raw json.RawMessage) (any, error) {
	var params SessionRef
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid session.stop params")
	}
	d.sessionsMu.Lock()
	t := d.terminals[params.SessionID]
	c := d.chats[params.SessionID]
	d.sessionsMu.Unlock()
	if t != nil {
		if params.IncarnationID != "" && t.incarnationID != params.IncarnationID {
			return nil, protocol.Errorf("session_not_found", "incarnation mismatch")
		}
		_ = t.stop(params.Requested)
		return map[string]any{"ok": true}, nil
	}
	if c != nil {
		if params.IncarnationID != "" && c.incarnationID != params.IncarnationID {
			return nil, protocol.Errorf("session_not_found", "incarnation mismatch")
		}
		if err := c.stop(context.Background(), params.Requested); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	}
	return map[string]any{"ok": true}, nil
}

func (d *Daemon) removeSession(raw json.RawMessage) (any, error) {
	var params SessionRef
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid session.remove params")
	}
	d.sessionsMu.Lock()
	t := d.terminals[params.SessionID]
	c := d.chats[params.SessionID]
	removeTerminal := t != nil && (params.IncarnationID == "" || t.incarnationID == params.IncarnationID)
	removeChat := c != nil && (params.IncarnationID == "" || c.incarnationID == params.IncarnationID)
	if removeTerminal {
		delete(d.terminals, params.SessionID)
	}
	if removeChat {
		delete(d.chats, params.SessionID)
	}
	d.sessionsMu.Unlock()
	if removeTerminal {
		_ = t.remove()
	}
	if removeChat {
		c.remove()
	}
	_ = d.writeRegistry()
	d.scheduleIdle()
	return map[string]any{"ok": true}, nil
}

var (
	_ = io.EOF
	_ = session.StateLive
)
