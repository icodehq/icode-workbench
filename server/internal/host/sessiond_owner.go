package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

type slotClient struct {
	client   *sessiond.Client
	hello    sessiond.HelloResult
	version  string
	sessions map[string]sessiond.SessionInfo
}

type ownerRuntime struct {
	hostData      string
	runtimeRoot   string
	profileDir    string
	hostID        string
	version       string
	daemonBinary  string
	bridgeCommand []string
	bridgeEnv     []string
	logger        *slog.Logger
	store         *hostdata.Store

	mu          sync.Mutex
	clients     map[string]*slotClient
	bySession   map[string]*slotClient
	activityOut chan session.OwnerActivityUpdate
	closed      bool
	starting    map[string]bool
}

func newOwnerRuntime(opts Options, store *hostdata.Store, logger *slog.Logger) *ownerRuntime {
	runtimeRoot := opts.SessionDaemonRuntimeRoot
	if runtimeRoot == "" {
		runtimeRoot = runtime.DefaultRuntimeRoot()
	}
	profileDir := runtime.DefaultProfileDir()
	if opts.EndpointFile != "" {
		// runtime-endpoint.json lives in the profile dir.
		profileDir = filepath.Dir(opts.EndpointFile)
	}
	binary := ""
	if len(opts.SessionDaemonCommand) > 0 {
		binary = opts.SessionDaemonCommand[0]
	}
	o := &ownerRuntime{
		hostData: opts.DataDir, runtimeRoot: runtimeRoot, profileDir: profileDir,
		hostID: opts.Identity.HostID, version: opts.Version,
		daemonBinary: binary, bridgeCommand: append([]string(nil), opts.BridgeCommand...),
		bridgeEnv: append([]string(nil), opts.BridgeEnv...), logger: logger, store: store,
		clients: make(map[string]*slotClient), bySession: make(map[string]*slotClient),
		activityOut: make(chan session.OwnerActivityUpdate, 512),
		starting:    make(map[string]bool),
	}
	return o
}

func (o *ownerRuntime) ActivityUpdates() <-chan session.OwnerActivityUpdate { return o.activityOut }

func (o *ownerRuntime) bridgeEnvPairs() []string {
	pairs := []string{}
	if len(o.bridgeCommand) >= 2 {
		pairs = append(pairs, "ICODE_BRIDGE_NODE="+o.bridgeCommand[0], "ICODE_BRIDGE_SCRIPT="+o.bridgeCommand[1])
	}
	pairs = append(pairs, o.bridgeEnv...)
	return pairs
}

func (o *ownerRuntime) discover(ctx context.Context) error {
	slotsDir := filepath.Join(o.hostData, "sessiond", "slots")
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
		var reg sessiond.SlotRegistry
		if err := runtime.ReadJSON(filepath.Join(slotsDir, entry.Name()), &reg); err != nil {
			continue
		}
		if reg.SlotID == "" || reg.Endpoint == "" {
			continue
		}
		o.mu.Lock()
		_, exists := o.clients[reg.SlotID]
		o.mu.Unlock()
		if exists {
			continue
		}
		if !runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			// Stale slot registration: clean artifacts; host session recovery
			// will handle any DB rows that referenced it.
			_ = os.Remove(filepath.Join(slotsDir, entry.Name()))
			_ = os.Remove(reg.TokenFile)
			localipc.RemoveStale(reg.Endpoint)
			continue
		}
		tokenData, err := os.ReadFile(reg.TokenFile)
		if err != nil {
			continue
		}
		dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		client, hello, err := sessiond.Dial(dialCtx, reg.Endpoint, sessiond.ClientOptions{
			Token: strings.TrimSpace(string(tokenData)), Client: "icodelet",
			ClientVersion: o.version, HostID: o.hostID,
			ProtocolMin: sessiond.ProtocolVersion, ProtocolMax: sessiond.ProtocolVersion,
		})
		cancel()
		if err != nil {
			o.logger.Warn("sessiond slot dial failed", "slot", reg.SlotID, "error", err)
			continue
		}
		o.registerClient(client, hello, reg.Version)
	}
	return nil
}

func (o *ownerRuntime) registerClient(client *sessiond.Client, hello sessiond.HelloResult, version string) {
	sc := &slotClient{
		client: client, hello: hello, version: version,
		sessions: make(map[string]sessiond.SessionInfo),
	}
	for _, info := range hello.Sessions {
		sc.sessions[info.SessionID] = info
	}
	o.mu.Lock()
	o.clients[hello.SlotID] = sc
	for id := range sc.sessions {
		o.bySession[id] = sc
	}
	o.mu.Unlock()
	go o.watchClient(client)
	go o.forwardActivity(client)
}

// watchClient drops a slot client once its connection ends. A sessiond slot
// exits on its own after an idle period (or on crash), so cached clients must
// not be handed out after their connection closes.
func (o *ownerRuntime) watchClient(client *sessiond.Client) {
	<-client.Done()
	o.removeClient(client)
}

func (o *ownerRuntime) removeClient(client *sessiond.Client) {
	o.mu.Lock()
	removed := ""
	for slotID, sc := range o.clients {
		if sc.client != client {
			continue
		}
		removed = slotID
		delete(o.clients, slotID)
		for sessionID, owner := range o.bySession {
			if owner == sc {
				delete(o.bySession, sessionID)
			}
		}
		break
	}
	o.mu.Unlock()
	if removed != "" {
		o.logger.Info("sessiond slot disconnected", "slot", removed)
	}
	_ = client.Close()
}

// pruneClosedClientsLocked removes slot clients whose connection has ended.
// The caller must hold o.mu.
func (o *ownerRuntime) pruneClosedClientsLocked() {
	for slotID, sc := range o.clients {
		if !sc.client.Closed() {
			continue
		}
		delete(o.clients, slotID)
		for sessionID, owner := range o.bySession {
			if owner == sc {
				delete(o.bySession, sessionID)
			}
		}
	}
}

func (o *ownerRuntime) forwardActivity(client *sessiond.Client) {
	for note := range client.SubscribeActivity() {
		select {
		case o.activityOut <- session.OwnerActivityUpdate{
			SessionID: note.SessionID, IncarnationID: note.IncarnationID,
			Harness: note.Harness, Summary: note.Summary,
			ClaudeSessionID: note.ClaudeSessionID,
		}:
		default:
		}
	}
}

func (o *ownerRuntime) preferredSlot(ctx context.Context) (*slotClient, error) {
	o.mu.Lock()
	o.pruneClosedClientsLocked()
	if len(o.clients) > 0 {
		// Prefer the newest daemon version among connected slots when it is
		// compatible with this host.
		var best *slotClient
		for _, sc := range o.clients {
			if best == nil || runtime.CompareSemver(sc.version, best.version) > 0 {
				best = sc
			}
		}
		// If runtime current.json names a newer staged daemon version, start
		// that slot for new sessions instead of reusing an older slot.
		if preferredVersion, ok := o.preferredDaemonVersion(); ok {
			for _, sc := range o.clients {
				if sc.version == preferredVersion {
					o.mu.Unlock()
					return sc, nil
				}
			}
			o.mu.Unlock()
			client, err := o.startSlot(ctx, preferredVersion)
			if err == nil {
				return client, nil
			}
			o.logger.Warn("preferred sessiond slot unavailable; using existing slot", "version", preferredVersion, "error", err)
			return best, nil
		}
		o.mu.Unlock()
		return best, nil
	}
	o.mu.Unlock()
	version, _ := o.preferredDaemonVersion()
	return o.startSlot(ctx, version)
}

func (o *ownerRuntime) preferredDaemonVersion() (string, bool) {
	paths := runtime.Paths{RuntimeRoot: o.runtimeRoot}
	current, err := paths.ReadCurrent()
	if err == nil && current != nil && current.DaemonVersion != "" {
		// Staged runtimes have a version directory; dev/sibling runtimes use
		// the current version label with the sibling binary.
		return current.DaemonVersion, true
	}
	available, _ := paths.Available()
	versions := make([]string, 0, len(available))
	for version, manifest := range available {
		if supportsDaemonProtocol(manifest.DaemonProtocol) {
			versions = append(versions, version)
		}
	}
	if len(versions) > 0 {
		sort.Slice(versions, func(i, j int) bool {
			return runtime.CompareSemver(versions[i], versions[j]) < 0
		})
		return versions[len(versions)-1], true
	}
	return "", false
}

func supportsDaemonProtocol(r runtime.ProtocolRange) bool {
	if r.Min == 0 && r.Max == 0 {
		return true
	}
	return r.Min <= sessiond.ProtocolVersion && sessiond.ProtocolVersion <= r.Max
}

func (o *ownerRuntime) startSlot(ctx context.Context, version string) (*slotClient, error) {
	o.mu.Lock()
	if o.closed {
		o.mu.Unlock()
		return nil, errors.New("session owner runtime closed")
	}
	if version == "" {
		version = "dev"
	}
	if o.starting[version] {
		o.mu.Unlock()
		// Another caller is starting this version; wait briefly for it.
		for i := 0; i < 100; i++ {
			time.Sleep(50 * time.Millisecond)
			o.mu.Lock()
			for _, sc := range o.clients {
				if sc.version == version && !sc.client.Closed() {
					o.mu.Unlock()
					return sc, nil
				}
			}
			o.mu.Unlock()
		}
		return nil, errors.New("sessiond slot did not become ready")
	}
	o.starting[version] = true
	o.mu.Unlock()
	defer func() {
		o.mu.Lock()
		delete(o.starting, version)
		o.mu.Unlock()
	}()
	binary := o.daemonBinary
	paths := runtime.Paths{RuntimeRoot: o.runtimeRoot, HostDataDir: o.hostData}
	if path, err := paths.ResolveComponentBinary(version, "icode-sessiond"); err == nil {
		binary = path
	}
	if binary == "" {
		return nil, errors.New("sessiond binary is not configured")
	}
	slotID := "sd_" + sanitizeSlotPart(version) + "_" + randomSlotSuffix()
	args := []string{
		"--host-data", o.hostData,
		"--runtime-root", o.runtimeRoot,
		"--slot-id", slotID,
		"--version", version,
	}
	if bridge, _ := json.Marshal(map[string]any{"command": o.bridgeCommand, "env": o.bridgeEnv}); len(bridge) > 0 {
		args = append(args, "--bridge-json", string(bridge))
	}
	logPath := filepath.Join(o.runtimeRoot, "logs", "sessiond-"+slotID+".log")
	proc, err := runtime.StartDetached(binary, args, nil, logPath)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(15 * time.Second)
	registryPath := sessiond.SlotRegistryPath(o.hostData, slotID)
	for time.Now().Before(deadline) {
		if err := ctx.Err(); err != nil {
			_ = proc.Kill()
			return nil, err
		}
		var reg sessiond.SlotRegistry
		if runtime.ReadJSON(registryPath, &reg) == nil && reg.SlotID == slotID {
			tokenData, err := os.ReadFile(reg.TokenFile)
			if err != nil {
				time.Sleep(50 * time.Millisecond)
				continue
			}
			dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			client, hello, err := sessiond.Dial(dialCtx, reg.Endpoint, sessiond.ClientOptions{
				Token: strings.TrimSpace(string(tokenData)), Client: "icodelet",
				ClientVersion: o.version, HostID: o.hostID,
				ProtocolMin: sessiond.ProtocolVersion, ProtocolMax: sessiond.ProtocolVersion,
			})
			cancel()
			if err == nil {
				o.registerClient(client, hello, version)
				o.mu.Lock()
				sc := o.clients[hello.SlotID]
				o.mu.Unlock()
				return sc, nil
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = proc.Kill()
	return nil, fmt.Errorf("sessiond slot %s did not become ready", version)
}

func sanitizeSlotPart(value string) string {
	value = strings.ReplaceAll(value, "/", "_")
	value = strings.ReplaceAll(value, "\\", "_")
	value = strings.ReplaceAll(value, ".", "_")
	value = strings.ReplaceAll(value, "+", "_")
	if len(value) > 24 {
		value = value[:24]
	}
	if value == "" {
		return "dev"
	}
	return value
}

func randomSlotSuffix() string {
	return fmt.Sprintf("%d", time.Now().UnixNano()%1_000_000)
}

// buildAdoptions discovers daemon sessions and builds session.Adoption entries
// for live DB rows. Orphan daemon sessions are stopped explicitly and logged.
func (o *ownerRuntime) buildAdoptions(ctx context.Context, store *hostdata.Store) ([]session.Adoption, error) {
	if err := o.discover(ctx); err != nil {
		return nil, err
	}
	// Refresh session lists from every connected slot.
	o.mu.Lock()
	clients := make([]*slotClient, 0, len(o.clients))
	for _, sc := range o.clients {
		clients = append(clients, sc)
	}
	o.mu.Unlock()
	var adoptions []session.Adoption
	for _, sc := range clients {
		listCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		sessions, err := sc.client.ListSessions(listCtx)
		cancel()
		if err != nil {
			continue
		}
		for _, info := range sessions {
			if info.Closed && info.LastSeq == 0 {
				continue
			}
			rec, err := store.Sessions().Get(ctx, info.SessionID)
			if err != nil || rec.IncarnationID != info.IncarnationID || (rec.State != session.StateLive && rec.State != session.StateStarting) {
				// Explicitly stop sessions the DB does not know about; never
				// leave an invisible process behind.
				stopCtx, stopCancel := context.WithTimeout(ctx, 5*time.Second)
				_ = sc.client.StopSession(stopCtx, info.SessionID, info.IncarnationID, true)
				stopCancel()
				o.logger.Warn("sessiond orphan stopped", "session", info.SessionID, "incarnation", info.IncarnationID)
				continue
			}
			cursor := int64(0)
			if owner, err := store.SessionOwner().Get(ctx, info.SessionID); err == nil && owner.IncarnationID == info.IncarnationID {
				cursor = owner.AckedSeq
			}
			adoption := session.Adoption{
				SessionID: info.SessionID, IncarnationID: info.IncarnationID,
				SlotID: sc.hello.SlotID, DaemonVersion: sc.version,
				DaemonProtocol: sc.hello.Protocol, RuntimeID: info.RuntimeID, AckedSeq: cursor,
			}
			for _, pending := range info.PendingRequests {
				adoption.PendingRequests = append(adoption.PendingRequests, pending.RequestID)
			}
			if info.Kind == "chat" {
				sc.client.SetDeferAcks(true)
				proxy, attach, err := sc.client.AttachChat(ctx, info.SessionID, info.IncarnationID, cursor)
				if err != nil {
					o.logger.Warn("sessiond chat attach failed", "session", info.SessionID, "error", err)
					continue
				}
				if attach.Closed && len(attach.Replay) == 0 {
					_ = sc.client.RemoveSession(ctx, info.SessionID, info.IncarnationID)
					continue
				}
				adoption.Chat = proxy
				adoption.RuntimeID = attach.RuntimeID
				if attach.Activity != nil {
					adoption.Activity = attach.Activity
				}
			} else {
				proxy, attach, err := sc.client.AttachTerminal(ctx, info.SessionID, info.IncarnationID, 0)
				if err != nil {
					o.logger.Warn("sessiond terminal attach failed", "session", info.SessionID, "error", err)
					continue
				}
				if attach.Closed {
					_ = sc.client.RemoveSession(ctx, info.SessionID, info.IncarnationID)
					continue
				}
				adoption.Terminal = proxy
				adoption.RuntimeID = attach.RuntimeID
				if attach.Activity != nil {
					adoption.Activity = attach.Activity
				}
			}
			adoptions = append(adoptions, adoption)
		}
	}
	return adoptions, nil
}

// --- session.ChatRuntime implementation ---

func (o *ownerRuntime) Start(ctx context.Context) error {
	_, err := o.preferredSlot(ctx)
	return err
}

func (o *ownerRuntime) Adapters() []session.ChatAdapterInfo {
	o.mu.Lock()
	o.pruneClosedClientsLocked()
	clients := make([]*slotClient, 0, len(o.clients))
	for _, sc := range o.clients {
		clients = append(clients, sc)
	}
	o.mu.Unlock()
	if len(clients) == 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		sc, err := o.preferredSlot(ctx)
		if err == nil {
			clients = append(clients, sc)
		}
	}
	seen := map[string]bool{}
	var out []session.ChatAdapterInfo
	for _, sc := range clients {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		adapters, err := sc.client.ChatAdapters(ctx)
		cancel()
		if err != nil {
			o.logger.Warn("sessiond adapters unavailable", "slot", sc.hello.SlotID, "error", err)
			if sc.client.Closed() {
				o.removeClient(sc.client)
			}
			continue
		}
		for _, adapter := range adapters {
			if seen[adapter.Harness] {
				continue
			}
			seen[adapter.Harness] = true
			out = append(out, adapter)
		}
	}
	return out
}

func (o *ownerRuntime) cleanupPathsFor(incarnation string) []string {
	root := filepath.Join(o.hostData, "providers", "ephemeral", incarnation)
	return []string{root}
}

// onLiveSlot runs fn against a live sessiond slot, replacing a cached slot
// that closed between selection and use (for example when the daemon exits on
// idle in the race window) and retrying once.
func (o *ownerRuntime) onLiveSlot(ctx context.Context, fn func(sc *slotClient) error) error {
	sc, err := o.preferredSlot(ctx)
	if err != nil {
		return err
	}
	err = fn(sc)
	if err != nil && sc.client.Closed() {
		o.removeClient(sc.client)
		fresh, freshErr := o.preferredSlot(ctx)
		if freshErr != nil {
			return err
		}
		return fn(fresh)
	}
	return err
}

func (o *ownerRuntime) Open(ctx context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	var proxy session.ChatSession
	var used *slotClient
	err := o.onLiveSlot(ctx, func(sc *slotClient) error {
		p, _, openErr := sc.client.OpenChat(ctx, req, false, o.cleanupPathsFor(req.IncarnationID))
		if openErr != nil {
			return openErr
		}
		proxy, used = p, sc
		return nil
	})
	if err != nil {
		return nil, mapOwnerError(err)
	}
	o.bindSession(used, req.SessionID, sessiond.SessionInfo{SessionID: req.SessionID, IncarnationID: req.IncarnationID, Kind: "chat"})
	return proxy, nil
}

func (o *ownerRuntime) Resume(ctx context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	var proxy session.ChatSession
	var used *slotClient
	err := o.onLiveSlot(ctx, func(sc *slotClient) error {
		p, _, openErr := sc.client.OpenChat(ctx, req, true, o.cleanupPathsFor(req.IncarnationID))
		if openErr != nil {
			return openErr
		}
		proxy, used = p, sc
		return nil
	})
	if err != nil {
		return nil, mapOwnerError(err)
	}
	o.bindSession(used, req.SessionID, sessiond.SessionInfo{SessionID: req.SessionID, IncarnationID: req.IncarnationID, Kind: "chat"})
	return proxy, nil
}

func (o *ownerRuntime) Close(ctx context.Context) error {
	o.mu.Lock()
	if o.closed {
		o.mu.Unlock()
		return nil
	}
	o.closed = true
	clients := make([]*slotClient, 0, len(o.clients))
	for _, sc := range o.clients {
		clients = append(clients, sc)
	}
	o.clients = make(map[string]*slotClient)
	o.mu.Unlock()
	for _, sc := range clients {
		_ = sc.client.Close()
	}
	return nil
}

func (o *ownerRuntime) CommitOwnerAcks(ctx context.Context) error {
	o.mu.Lock()
	clients := make([]*slotClient, 0, len(o.clients))
	for _, sc := range o.clients {
		clients = append(clients, sc)
	}
	o.mu.Unlock()
	var firstErr error
	for _, sc := range clients {
		if err := sc.client.CommitAcks(ctx); err != nil && firstErr == nil {
			firstErr = err
		}
		sc.client.SetDeferAcks(false)
	}
	return firstErr
}

func (o *ownerRuntime) DropOwnerAcks() {
	o.mu.Lock()
	clients := make([]*slotClient, 0, len(o.clients))
	for _, sc := range o.clients {
		clients = append(clients, sc)
	}
	o.mu.Unlock()
	for _, sc := range clients {
		sc.client.DropAcks()
	}
}

func (o *ownerRuntime) bindSession(sc *slotClient, sessionID string, info sessiond.SessionInfo) {
	o.mu.Lock()
	sc.sessions[sessionID] = info
	o.bySession[sessionID] = sc
	o.mu.Unlock()
}

func (o *ownerRuntime) clientForSession(ctx context.Context, sessionID, incarnationID string) (*slotClient, error) {
	o.mu.Lock()
	sc := o.bySession[sessionID]
	o.mu.Unlock()
	if sc != nil {
		return sc, nil
	}
	_ = o.discover(ctx)
	o.mu.Lock()
	sc = o.bySession[sessionID]
	o.mu.Unlock()
	if sc != nil {
		return sc, nil
	}
	// Fall back to listing sessions on every connected slot.
	o.mu.Lock()
	clients := make([]*slotClient, 0, len(o.clients))
	for _, c := range o.clients {
		clients = append(clients, c)
	}
	o.mu.Unlock()
	for _, c := range clients {
		sessions, err := c.client.ListSessions(ctx)
		if err != nil {
			continue
		}
		for _, info := range sessions {
			if info.SessionID == sessionID && (incarnationID == "" || info.IncarnationID == incarnationID) {
				o.bindSession(c, sessionID, info)
				return c, nil
			}
		}
	}
	return nil, fmt.Errorf("session %s is not owned by any sessiond slot", sessionID)
}

// --- session.TerminalOwner implementation ---

func (o *ownerRuntime) SpawnTerminal(ctx context.Context, spec session.TerminalOwnerSpec) (session.TerminalSession, error) {
	terminal := &sessiond.TerminalSpec{
		Argv: spec.Argv, Dir: spec.Dir, Env: spec.Env, Cols: spec.Cols, Rows: spec.Rows,
		ScrollbackBytes: spec.ScrollbackBytes,
	}
	if spec.Activity != nil {
		terminal.Harness = spec.Activity.Harness
		terminal.HarnessVersion = spec.Activity.Version
		terminal.Capabilities = spec.Activity.Capabilities
		terminal.PrepareActivity = true
	}
	var proxy session.TerminalSession
	var used *slotClient
	err := o.onLiveSlot(ctx, func(sc *slotClient) error {
		p, spawnErr := sc.client.SpawnTerminal(ctx, sessiond.SpawnParams{
			Kind: "terminal", SessionID: spec.SessionID, IncarnationID: spec.IncarnationID,
			Terminal: terminal, CleanupPaths: spec.CleanupPaths,
		})
		if spawnErr != nil {
			return spawnErr
		}
		proxy, used = p, sc
		return nil
	})
	if err != nil {
		return nil, mapOwnerError(err)
	}
	o.bindSession(used, spec.SessionID, sessiond.SessionInfo{SessionID: spec.SessionID, IncarnationID: spec.IncarnationID, Kind: "terminal"})
	return proxy, nil
}

func (o *ownerRuntime) AttachTerminal(ctx context.Context, sessionID, incarnationID string, sinceSeq int64) (session.TerminalSession, error) {
	sc, err := o.clientForSession(ctx, sessionID, incarnationID)
	if err != nil {
		return nil, err
	}
	proxy, _, err := sc.client.AttachTerminal(ctx, sessionID, incarnationID, sinceSeq)
	return proxy, err
}

func (o *ownerRuntime) RemoveTerminal(ctx context.Context, sessionID, incarnationID string) error {
	sc, err := o.clientForSession(ctx, sessionID, incarnationID)
	if err != nil {
		return nil
	}
	err = sc.client.RemoveSession(ctx, sessionID, incarnationID)
	if err != nil {
		var rpc *protocol.RPCError
		if errors.As(err, &rpc) && rpc.Data != nil && rpc.Data.Code == "session_not_found" {
			return nil
		}
	}
	if err == nil {
		o.mu.Lock()
		delete(o.bySession, sessionID)
		o.mu.Unlock()
	}
	return err
}

// StopAllSlots asks every connected daemon slot to shut down its sessions
// (explicit Stop & Quit / storage-move path).
func (o *ownerRuntime) StopAllSlots(ctx context.Context) error {
	o.mu.Lock()
	clients := make([]*slotClient, 0, len(o.clients))
	for _, sc := range o.clients {
		clients = append(clients, sc)
	}
	o.mu.Unlock()
	var firstErr error
	for _, sc := range clients {
		if err := sc.client.Shutdown(ctx); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func mapOwnerError(err error) error {
	if err == nil {
		return nil
	}
	var rpc *protocol.RPCError
	if errors.As(err, &rpc) && rpc.Data != nil {
		switch rpc.Data.Code {
		case "chat_turn_active":
			return session.ErrChatTurnActive
		case "chat_turn_not_active":
			return session.ErrChatTurnNotActive
		case "chat_request_not_found":
			return session.ErrChatRequestNotFound
		case "chat_request_resolved":
			return session.ErrChatRequestResolved
		case "chat_unavailable":
			return fmt.Errorf("%w: %s", session.ErrChatUnavailable, rpc.Message)
		case "unsupported_permission_mode":
			return session.ErrUnsupportedPermissionMode
		case "chat_background_task_unsupported":
			return session.ErrBackgroundTaskUnsupported
		case "launch_failed":
			return fmt.Errorf("session launch failed: %s", rpc.Message)
		}
	}
	return err
}

var (
	_ session.ChatRuntime   = (*ownerRuntime)(nil)
	_ session.TerminalOwner = (*ownerRuntime)(nil)
	_                       = activity.Summary{}
)
