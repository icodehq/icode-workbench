package host

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/agentbridge"
	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/harness/trust"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/hostfs"
	"github.com/icodehq/icode-workbench/server/internal/lockfile"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

// Options configures the host agent.
type Options struct {
	DataDir string
	// WorktreeRoot overrides the managed worktree directory. Empty uses
	// <DataDir>/worktrees, which is the legacy local-app layout.
	WorktreeRoot string
	// LocationFile is a fixed file outside DataDir that records a moved host
	// data directory. Empty disables storage.info/move for this host.
	LocationFile string
	Version      string
	Identity     Identity
	Backend      Backend
	Logger       *slog.Logger
	CAFile       string
	Insecure     bool
	// WorkspaceTrust overrides the default folder-trust seeder. Tests pass a
	// temp-home seeder (or another no-op) so they never touch the real home.
	WorkspaceTrust session.TrustPreparer
	// BridgeCommand launches icode-bridge (for example node <dist>). Empty
	// disables chat while leaving terminal sessions available.
	BridgeCommand []string
	BridgeEnv     []string
	// CLICommand overrides the command injected as ICODE_CLI_COMMAND for Bot
	// chats. Empty resolves a sibling icodectl or this binary's bot-cli.
	CLICommand string
	// EndpointFile optionally points at runtime-endpoint.json. The host reloads
	// apiUrl before reconnecting so API port changes never require a host
	// restart.
	EndpointFile string
	// SessionDaemonCommand launches icode-sessiond for production session
	// ownership. Empty keeps the legacy in-process runtime (used by unit tests).
	SessionDaemonCommand []string
	// SessionDaemonRuntimeRoot is the runtime version root containing staged
	// daemon binaries. Empty derives it from the environment.
	SessionDaemonRuntimeRoot string
}

// Agent runs the host runtime and its outbound control connection.
type Agent struct {
	opts           Options
	identity       Identity
	logger         *slog.Logger
	backend        Backend
	browser        *hostfs.Browser
	ops            *operationRegistry
	store          *hostdata.Store
	workspace      *workspace.Service
	service        *session.Service
	bot            *bot.Service
	owner          *ownerRuntime
	resolver       *remoteResolver
	groupSnapshots groupSnapshotStore
	lock           *lockfile.Lock
	controlLn      net.Listener
	controlToken   string
	quiescing      atomic.Bool

	mu            sync.Mutex
	protocol      int
	conn          *protocol.Conn
	subscriptions map[string]context.CancelFunc
	terminals     map[string]*terminalBridge
	fileWatches   map[string]*fileWatchBridge
	searches      map[string]*searchEntry
	closed        bool
	// moveExit is overridable by tests; production exits after the RPC reply.
	moveExit func()
}

type searchEntry struct {
	cancel context.CancelFunc
}

type terminalBridge struct {
	terminal TerminalAttachment
	cancel   context.CancelFunc
}

type hostMaterializer struct {
	m *provider.Materializer
}

func (h hostMaterializer) Materialize(ctx context.Context, cfg provider.Config, plan *provider.Plan, scope string) (provider.Materialization, error) {
	return h.m.MaterializeScoped(cfg, plan, scope)
}

func (h hostMaterializer) Sweep(ctx context.Context) error { return h.m.Sweep(ctx) }

// New loads host.json and constructs the session service and agent.
func New(opts Options) (*Agent, error) {
	if opts.DataDir == "" {
		dir, err := DefaultDataDir()
		if err != nil {
			return nil, err
		}
		opts.DataDir = dir
	}
	if !filepath.IsAbs(opts.DataDir) {
		return nil, fmt.Errorf("host: data dir must be absolute")
	}
	opts.DataDir = filepath.Clean(opts.DataDir)
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	identity := opts.Identity
	if identity.HostID == "" {
		loaded, err := LoadIdentity(opts.DataDir)
		if err != nil {
			return nil, err
		}
		identity = loaded
	}
	if opts.CAFile == "" {
		opts.CAFile = identity.CAFile
	}
	normalized, err := normalizeAPIURL(identity.APIURL, opts.Insecure)
	if err != nil {
		return nil, err
	}
	identity.APIURL = normalized
	lock, err := lockfile.Acquire(filepath.Join(opts.DataDir, "host.lock"))
	if err != nil {
		return nil, err
	}
	closeLock := func() { _ = lock.Close() }
	agent := &Agent{
		opts: opts, identity: identity, logger: opts.Logger, lock: lock,
		browser:       hostfs.NewBrowser(),
		ops:           newOperationRegistry(),
		subscriptions: make(map[string]context.CancelFunc),
		terminals:     make(map[string]*terminalBridge),
		fileWatches:   make(map[string]*fileWatchBridge),
		searches:      make(map[string]*searchEntry),
		moveExit: func() {
			// Give the RPC response time to reach the API before the supervisor
			// observes the exit and runs the off-process migration.
			go func() {
				time.Sleep(500 * time.Millisecond)
				os.Exit(0)
			}()
		},
	}
	agent.resolver = &remoteResolver{agent: agent}
	if opts.Backend != nil {
		agent.backend = opts.Backend
		return agent, nil
	}

	detector := harness.NewDetector()
	homeDir, _ := os.UserHomeDir()
	materializer, err := provider.NewMaterializer(provider.MaterializerOptions{
		Root: filepath.Join(opts.DataDir, "providers"), HomeDir: homeDir,
		Env: detector.Environ(), NoSeed: true,
	})
	if err != nil {
		closeLock()
		return nil, err
	}
	store, err := hostdata.Open(filepath.Join(opts.DataDir, "host.db"))
	if err != nil {
		closeLock()
		return nil, err
	}
	workspaceService, err := workspace.New(workspace.Options{
		DataDir: opts.DataDir, WorktreeRoot: opts.WorktreeRoot, Store: store,
		Warnf: func(format string, args ...any) {
			opts.Logger.Warn("workspace warning", "message", fmt.Sprintf(format, args...))
		},
	})
	if err != nil {
		_ = store.Close()
		closeLock()
		return nil, err
	}
	trustPreparer := opts.WorkspaceTrust
	if trustPreparer == nil {
		trustPreparer = trust.New(trust.Options{HomeDir: homeDir, Env: detector.Environ()})
	}
	var chat session.ChatRuntime
	var owner *ownerRuntime
	var terminalOwner session.TerminalOwner
	var ownerActivity <-chan session.OwnerActivityUpdate
	var adoptions []session.Adoption
	var externalActivity bool
	if len(opts.SessionDaemonCommand) > 0 {
		owner = newOwnerRuntime(opts, store, opts.Logger)
		adoptCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		var err error
		adoptions, err = owner.buildAdoptions(adoptCtx, store)
		cancel()
		if err != nil {
			_ = workspaceService.Close()
			_ = store.Close()
			closeLock()
			return nil, err
		}
		chat = owner
		terminalOwner = owner
		ownerActivity = owner.ActivityUpdates()
		externalActivity = true
	} else if len(opts.BridgeCommand) > 0 {
		chat = agentbridge.New(agentbridge.Options{
			Command: opts.BridgeCommand,
			Env:     opts.BridgeEnv,
			Logger:  opts.Logger,
		})
	}
	botService, err := bot.New(bot.Options{
		Store: store, DataDir: opts.DataDir,
		ProviderHarness: func(ctx context.Context, providerID string) (string, error) {
			cfg, err := agent.resolver.Resolve(ctx, providerID)
			if err != nil {
				return "", err
			}
			return string(cfg.Harness), nil
		},
	})
	if err != nil {
		_ = workspaceService.Close()
		_ = store.Close()
		closeLock()
		return nil, err
	}
	service, err := session.New(session.Options{
		DataDir:          opts.DataDir,
		Store:            store,
		Worktrees:        workspaceService,
		Bots:             botService,
		Groups:           botService,
		ProviderRoot:     filepath.Join(opts.DataDir, "providers"),
		AgentSessionRoot: filepath.Join(opts.DataDir, "agent-sessions"),
		ProviderResolver: agent.resolver,
		ProviderFiles:    hostMaterializer{m: materializer},
		HarnessDetector:  detector,
		WorkspaceTrust:   trustPreparer,
		Chat:             chat,
		TerminalOwner:    terminalOwner,
		ExternalActivity: externalActivity,
		OwnerActivity:    ownerActivity,
		Adoptions:        adoptions,
		BotEnv:           agent.botChatEnv,
		BotWorkGuide:     session.BotWorkGuide,
		Warnf: func(format string, args ...any) {
			opts.Logger.Warn("session warning", "message", fmt.Sprintf(format, args...))
		},
	})
	if err != nil {
		_ = workspaceService.Close()
		_ = store.Close()
		closeLock()
		return nil, err
	}
	botService.AttachSessions(service)
	agent.store = store
	agent.workspace = workspaceService
	agent.service = service
	agent.bot = botService
	agent.owner = owner
	agent.backend = serviceBackend{service: service, workspace: workspaceService, detector: detector}
	return agent, nil
}

// Run starts the session service and reconnects to the API until ctx ends.
func (a *Agent) Run(ctx context.Context) error {
	if ctx == nil {
		return fmt.Errorf("host: nil context")
	}
	if err := a.startServices(ctx); err != nil {
		return err
	}
	if a.service != nil {
		defer a.service.Close()
	}
	backoff := time.Second
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		connected, err := a.runOnce(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if connected {
			backoff = time.Second
		}
		delay := backoff
		if permanentError(err) {
			delay = 5 * time.Minute
			backoff = time.Minute
		} else {
			backoff *= 2
			if backoff > 60*time.Second {
				backoff = 60 * time.Second
			}
		}
		if err != nil {
			a.logger.Warn("host connection ended", "error", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(jitter(delay)):
		}
	}
}

// ServeListener accepts local bridge WebSocket connections instead of dialing
// the API. The local bridge owns the API connection and forwards messages.
func (a *Agent) ServeListener(ctx context.Context, ln net.Listener, secret string) error {
	return a.serveBridgeListener(ctx, ln, secret, false)
}

// ServeHostListener serves an independent guest host. Bridge connections may
// disconnect and reconnect (API or tunnel restarts) without stopping the host
// or its daemon-owned sessions; it exits only when ctx ends.
func (a *Agent) ServeHostListener(ctx context.Context, ln net.Listener, secret string) error {
	return a.serveBridgeListener(ctx, ln, secret, true)
}

func (a *Agent) serveBridgeListener(ctx context.Context, ln net.Listener, secret string, persistent bool) error {
	if ctx == nil {
		return fmt.Errorf("host: nil context")
	}
	if ln == nil {
		return fmt.Errorf("host: nil listener")
	}
	if secret == "" {
		return fmt.Errorf("host: bridge secret is required")
	}
	if err := a.startServices(ctx); err != nil {
		return err
	}
	if a.service != nil {
		defer a.service.Close()
	}
	served := make(chan struct{}, 1)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		provided := r.Header.Get("X-ICode-Bridge-Secret")
		if subtle.ConstantTimeCompare([]byte(provided), []byte(secret)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		conn, err := protocol.Accept(w, r, a.connOptions())
		if err != nil {
			a.logger.Warn("bridge connection rejected", "error", err)
			return
		}
		_, _ = a.serveConn(r.Context(), conn)
		if !persistent {
			select {
			case served <- struct{}{}:
			default:
			}
		}
	})
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	errCh := make(chan error, 1)
	go func() {
		errCh <- server.Serve(ln)
	}()
	if persistent {
		select {
		case <-ctx.Done():
			_ = server.Close()
			<-errCh
			return ctx.Err()
		case err := <-errCh:
			if err == http.ErrServerClosed {
				return nil
			}
			return err
		}
	}
	select {
	case <-ctx.Done():
		_ = server.Close()
		<-errCh
		return ctx.Err()
	case <-served:
		_ = server.Close()
		<-errCh
		return nil
	case err := <-errCh:
		return err
	}
}

func (a *Agent) startServices(ctx context.Context) error {
	if a.service == nil {
		return nil
	}
	if err := a.startHostControl(); err != nil {
		a.logger.Warn("host control socket unavailable", "error", err)
	}
	if a.workspace != nil {
		// Reconcile workspaces in the background so a slow /mnt/d git scan does
		// not block the bridge listener from serving incoming host connections.
		go func() {
			warnings, err := a.workspace.Reconcile(ctx)
			if err != nil {
				a.logger.Warn("workspace reconcile failed", "error", err)
				return
			}
			for _, warning := range warnings {
				a.logger.Warn("workspace reconcile", "message", warning)
			}
			a.workspace.RepairRepoAuth(ctx)
			resumed, err := a.workspace.ResumePreparations(ctx)
			if err != nil {
				a.logger.Warn("workspace preparation resume", "error", err)
			} else if len(resumed) > 0 {
				a.logger.Info("workspace preparation resumed", "repositories", len(resumed))
			}
		}()
	}
	if err := a.service.Start(ctx); err != nil {
		return err
	}
	if a.owner != nil {
		commitCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := a.owner.CommitOwnerAcks(commitCtx)
		cancel()
		if err != nil {
			a.logger.Warn("session owner ack commit failed", "error", err)
		}
	}
	return nil
}

func (a *Agent) connOptions() protocol.Options {
	return protocol.Options{
		Handler:       a.handleRequest,
		Notifications: a.handleNotification,
		BusyCode:      protocol.ErrHostBusy,
		ClosedCode:    protocol.ErrAPIOffline,
		Logger:        a.logger,
		OnReady:       a.setConn,
	}
}

func (a *Agent) refreshAPIEndpoint() {
	if strings.TrimSpace(a.opts.EndpointFile) == "" {
		return
	}
	data, err := os.ReadFile(a.opts.EndpointFile)
	if err != nil {
		return
	}
	var endpoint struct {
		APIURL string `json:"apiUrl"`
	}
	if json.Unmarshal(data, &endpoint) != nil || strings.TrimSpace(endpoint.APIURL) == "" {
		return
	}
	normalized, err := normalizeAPIURL(endpoint.APIURL, a.opts.Insecure)
	if err != nil {
		return
	}
	a.mu.Lock()
	a.identity.APIURL = normalized
	a.mu.Unlock()
}

func (a *Agent) runOnce(ctx context.Context) (bool, error) {
	a.refreshAPIEndpoint()
	client, err := newHTTPClient(a.opts.CAFile)
	if err != nil {
		return false, err
	}
	a.mu.Lock()
	apiURL := a.identity.APIURL
	a.mu.Unlock()
	url, err := websocketURL(apiURL)
	if err != nil {
		return false, err
	}
	header := http.Header{"Authorization": []string{"Bearer " + a.identity.HostToken}}
	opts := a.connOptions()
	opts.HTTPClient = client
	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	conn, err := protocol.Dial(dialCtx, url, header, opts)
	cancel()
	if err != nil {
		return false, err
	}
	return a.serveConn(ctx, conn)
}

func (a *Agent) serveConn(ctx context.Context, conn *protocol.Conn) (bool, error) {
	defer func() {
		a.dropConn(conn)
		conn.CloseNow()
	}()
	hello := protocol.HostHello{
		// LegacyVersion keeps old APIs (which require exact equality) happy;
		// ProtocolMin/Max advertise the supported interval to new APIs.
		ProtocolVersion: protocol.LegacyVersion,
		ProtocolMin:     protocol.MinSupportedVersion,
		ProtocolMax:     protocol.Version,
		HostID:          a.identity.HostID,
		HostVersion:     a.opts.Version,
		Platform:        runtime.GOOS,
		Arch:            runtime.GOARCH,
		Capabilities:    json.RawMessage(a.hostCapabilitiesJSON()),
	}
	helloCtx, helloCancel := context.WithTimeout(ctx, 5*time.Second)
	var helloResult protocol.HostHelloResult
	err := conn.Call(helloCtx, protocol.MethodHostHello, hello, &helloResult)
	helloCancel()
	if err != nil {
		return false, err
	}
	if helloResult.Protocol == 0 {
		// Old API without range negotiation: it accepted the legacy field.
		helloResult.Protocol = protocol.LegacyVersion
	}
	if helloResult.Protocol > protocol.Version || helloResult.Protocol < protocol.MinSupportedVersion {
		return false, fmt.Errorf("host: API negotiated unsupported protocol %d", helloResult.Protocol)
	}
	a.mu.Lock()
	a.protocol = helloResult.Protocol
	a.mu.Unlock()
	a.logger.Info("host connected", "hostId", a.identity.HostID, "connectionId", helloResult.ConnectionID, "protocol", helloResult.Protocol)

	heartbeatCtx, heartbeatCancel := context.WithCancel(ctx)
	defer heartbeatCancel()
	go a.heartbeat(heartbeatCtx, conn, helloResult.HeartbeatIntervalMS)

	select {
	case <-ctx.Done():
		conn.CloseNow()
		return true, ctx.Err()
	case <-conn.Done():
		return true, conn.Wait()
	}
}

func (a *Agent) heartbeat(ctx context.Context, conn *protocol.Conn, intervalMS int64) {
	interval := time.Duration(intervalMS) * time.Millisecond
	if interval <= 0 {
		interval = 20 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-conn.Done():
			return
		case <-ticker.C:
			sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := conn.Notify(sendCtx, protocol.MethodHostHeartbeat, protocol.Heartbeat{SentAt: time.Now().UTC()})
			cancel()
			if err != nil {
				conn.CloseNow()
				return
			}
		}
	}
}

func (a *Agent) setConn(conn *protocol.Conn) {
	a.mu.Lock()
	a.conn = conn
	a.mu.Unlock()
}

func (a *Agent) currentConn() *protocol.Conn {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.conn
}

func (a *Agent) dropConn(conn *protocol.Conn) {
	a.mu.Lock()
	if a.conn == conn {
		a.conn = nil
	}
	subscriptions := a.subscriptions
	terminals := a.terminals
	watches := a.fileWatches
	searches := a.searches
	a.subscriptions = make(map[string]context.CancelFunc)
	a.terminals = make(map[string]*terminalBridge)
	a.fileWatches = make(map[string]*fileWatchBridge)
	a.searches = make(map[string]*searchEntry)
	a.mu.Unlock()
	for _, cancel := range subscriptions {
		cancel()
	}
	for _, bridge := range terminals {
		bridge.cancel()
		_ = bridge.terminal.Close()
	}
	for _, bridge := range watches {
		bridge.cancel()
		_ = bridge.watch.Close()
	}
	for _, entry := range searches {
		entry.cancel()
	}
	a.ops.cancelAll()
}

func (a *Agent) addSubscription(streamID string, cancel context.CancelFunc) {
	a.mu.Lock()
	a.subscriptions[streamID] = cancel
	a.mu.Unlock()
}

func (a *Agent) removeSubscription(streamID string) {
	a.mu.Lock()
	delete(a.subscriptions, streamID)
	a.mu.Unlock()
}

func (a *Agent) addTerminal(streamID string, bridge *terminalBridge) {
	a.mu.Lock()
	a.terminals[streamID] = bridge
	a.mu.Unlock()
}

func (a *Agent) removeTerminal(streamID string) {
	a.mu.Lock()
	delete(a.terminals, streamID)
	a.mu.Unlock()
}

func (a *Agent) terminal(streamID string) (*terminalBridge, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	bridge, ok := a.terminals[streamID]
	return bridge, ok
}

func (a *Agent) cancelStream(streamID string) {
	a.mu.Lock()
	subscription := a.subscriptions[streamID]
	delete(a.subscriptions, streamID)
	terminal := a.terminals[streamID]
	delete(a.terminals, streamID)
	watch := a.fileWatches[streamID]
	delete(a.fileWatches, streamID)
	a.mu.Unlock()
	if subscription != nil {
		subscription()
	}
	if terminal != nil {
		terminal.cancel()
		_ = terminal.terminal.Close()
	}
	if watch != nil {
		watch.cancel()
		_ = watch.watch.Close()
	}
	a.ops.cancelMonitor(streamID)
}

// Close stops the control connection, streams, and the session service.
func (a *Agent) Close() error {
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return nil
	}
	a.closed = true
	conn := a.conn
	a.conn = nil
	subscriptions := a.subscriptions
	terminals := a.terminals
	watches := a.fileWatches
	searches := a.searches
	a.subscriptions = make(map[string]context.CancelFunc)
	a.terminals = make(map[string]*terminalBridge)
	a.fileWatches = make(map[string]*fileWatchBridge)
	a.searches = make(map[string]*searchEntry)
	a.mu.Unlock()
	for _, cancel := range subscriptions {
		cancel()
	}
	for _, bridge := range terminals {
		bridge.cancel()
		_ = bridge.terminal.Close()
	}
	for _, bridge := range watches {
		bridge.cancel()
		_ = bridge.watch.Close()
	}
	for _, entry := range searches {
		entry.cancel()
	}
	a.ops.cancelAll()
	if conn != nil {
		conn.CloseNow()
	}
	a.stopHostControl()
	var err error
	if a.service != nil {
		err = a.service.Close()
	}
	if a.workspace != nil {
		pruneCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		for _, warning := range a.workspace.PruneStaleWorktrees(pruneCtx) {
			a.logger.Warn("workspace prune", "message", warning)
		}
		cancel()
		if closeErr := a.workspace.Close(); err == nil {
			err = closeErr
		}
	}
	if a.owner != nil {
		if closeErr := a.owner.Close(context.Background()); err == nil {
			err = closeErr
		}
	}
	if a.store != nil {
		if closeErr := a.store.Close(); err == nil {
			err = closeErr
		}
	}
	if a.lock != nil {
		if lockErr := a.lock.Close(); err == nil {
			err = lockErr
		}
	}
	return err
}

func permanentError(err error) bool {
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) || rpc.Data == nil {
		return false
	}
	switch rpc.Data.Code {
	case protocol.ErrUnauthorized, protocol.ErrForbidden, protocol.ErrUnsupportedVersion:
		return true
	default:
		return false
	}
}

func jitter(delay time.Duration) time.Duration {
	if delay <= 0 {
		return time.Second
	}
	delta := int64(delay) / 5
	if delta <= 0 {
		return delay
	}
	return delay + time.Duration(rand.Int64N(2*delta)-delta)
}

func (a *Agent) hostCapabilitiesJSON() string {
	data, _ := json.Marshal(map[string]bool{
		"sessionOwner":      true,
		"endpointRefresh":   true,
		"protocolRange":     true,
		"remoteUpgrade":     a.remoteUpgradeAllowed(),
		"repoDefaultBranch": true,
	})
	return string(data)
}
