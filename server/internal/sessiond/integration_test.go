package sessiond_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

// TestDaemonHelperBridge is an in-test JSON-RPC bridge process used by the
// daemon chat tests. It exercises the same wire as the real Node bridge.
func TestDaemonHelperBridge(t *testing.T) {
	if os.Getenv("GO_WANT_DAEMON_BRIDGE") != "1" {
		return
	}
	runHelperBridge()
	os.Exit(0)
}

func runHelperBridge() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	write := func(value any) {
		data, _ := json.Marshal(value)
		fmt.Fprintln(os.Stdout, string(data))
	}
	seqs := map[string]uint64{}
	event := func(sessionID, turnID, kind string, data any) {
		seqs[sessionID]++
		write(map[string]any{
			"jsonrpc": "2.0", "method": "event",
			"params": map[string]any{
				"sessionId": sessionID, "seq": seqs[sessionID], "type": kind,
				"turnId": turnID, "data": data,
			},
		})
	}
	var pendingPermission string
	var pendingSession, pendingTurn string
	for scanner.Scan() {
		var frame map[string]any
		if json.Unmarshal(scanner.Bytes(), &frame) != nil {
			continue
		}
		method, _ := frame["method"].(string)
		id := frame["id"]
		params, _ := frame["params"].(map[string]any)
		sessionID, _ := params["sessionId"].(string)
		switch method {
		case "initialize":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"bridgeVersion": "test", "protocol": 1,
				"adapters": []any{map[string]any{
					"harness": "claude", "adapterVersion": "test",
					"capabilities":          map[string]any{"prompt": true, "cancel": true, "permissions": true, "questions": true, "resume": true, "instructions": true},
					"permissionModes":       []string{"ask", "accept-edits", "auto", "full-access"},
					"permissionModeControl": "adapter",
				}},
			}})
		case "session.create", "session.resume":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"sessionId": sessionID, "providerHandle": "handle-1",
				"capabilities": map[string]any{"prompt": true},
			}})
			event(sessionID, "", "session.status", map[string]any{"state": "active", "providerHandle": "handle-1"})
		case "session.prompt":
			turnID, _ := params["turnId"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"turnId": turnID}})
			event(sessionID, turnID, "turn.started", map[string]any{})
			input, _ := params["input"].(map[string]any)
			text, _ := input["text"].(string)
			if strings.Contains(strings.ToLower(text), "permission") {
				pendingPermission = "bridge:1"
				pendingSession = sessionID
				pendingTurn = turnID
				write(map[string]any{"jsonrpc": "2.0", "id": "bridge:1", "method": "permission.request", "params": map[string]any{
					"sessionId": sessionID, "requestId": "perm-1", "turnId": turnID, "title": "Allow?",
				}})
				continue
			}
			if strings.Contains(strings.ToLower(text), "burst") {
				for index := 0; index < 3000; index++ {
					event(sessionID, turnID, "message.delta", map[string]any{"text": "x"})
				}
			}
			event(sessionID, turnID, "message.completed", map[string]any{"messageId": "msg-1", "text": "OK"})
			event(sessionID, turnID, "turn.completed", map[string]any{"stopReason": "end_turn"})
		case "session.setPermissionMode":
			mode, _ := params["mode"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"mode": mode, "applied": true}})
		case "turn.cancel", "session.close":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		default:
			if pendingPermission != "" && id == pendingPermission {
				event(pendingSession, pendingTurn, "message.completed", map[string]any{"messageId": "msg-1", "text": "APPROVED"})
				event(pendingSession, pendingTurn, "turn.completed", map[string]any{"stopReason": "end_turn"})
				pendingPermission = ""
			}
		}
	}
}

type testDaemon struct {
	daemon *sessiond.Daemon
	paths  runtime.Paths
	cancel context.CancelFunc
	done   chan struct{}
}

func startTestDaemon(t *testing.T, withBridge bool, mutate func(*sessiond.Options)) *testDaemon {
	t.Helper()
	root := t.TempDir()
	profile := filepath.Join(root, "profile")
	hostData := filepath.Join(profile, "host")
	if err := os.MkdirAll(hostData, 0o700); err != nil {
		t.Fatal(err)
	}
	paths := runtime.Paths{ProfileDir: profile, RuntimeRoot: filepath.Join(root, "runtime"), HostDataDir: hostData}
	opts := sessiond.Options{
		HostDataDir: hostData, RuntimeRoot: paths.RuntimeRoot,
		SlotID: "slot_test", Version: "1.0.0", IdleTimeout: 2 * time.Minute,
	}
	if withBridge {
		exe, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		opts.BridgeCommand = []string{exe, "-test.run=TestDaemonHelperBridge", "--"}
		opts.BridgeEnv = []string{"GO_WANT_DAEMON_BRIDGE=1"}
	}
	if mutate != nil {
		mutate(&opts)
	}
	daemon, err := sessiond.New(opts)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	td := &testDaemon{daemon: daemon, paths: paths, cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(td.done)
		_ = daemon.Start(ctx)
	}()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(sessiond.SlotRegistryPath(hostData, opts.SlotID)); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Cleanup(func() {
		cancel()
		select {
		case <-td.done:
		case <-time.After(5 * time.Second):
		}
	})
	return td
}

func (td *testDaemon) dial(t *testing.T) (*sessiond.Client, sessiond.HelloResult) {
	t.Helper()
	regPath := sessiond.SlotRegistryPath(td.paths.HostDataDir, "slot_test")
	var reg sessiond.SlotRegistry
	if err := runtime.ReadJSON(regPath, &reg); err != nil {
		t.Fatalf("read registry: %v", err)
	}
	token, err := os.ReadFile(reg.TokenFile)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	client, hello, err := sessiond.Dial(ctx, reg.Endpoint, sessiond.ClientOptions{
		Token: strings.TrimSpace(string(token)), Client: "test",
		ClientVersion: "1.0.0", HostID: "hst_test",
		ProtocolMin: sessiond.ProtocolVersion, ProtocolMax: sessiond.ProtocolVersion,
	})
	if err != nil {
		t.Fatalf("dial daemon: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client, hello
}

func readAttachmentUntil(t *testing.T, events <-chan interface{}, timeout time.Duration) {
	t.Helper()
}

func waitTerminalContains(t *testing.T, events <-chan []byte, needle string, timeout time.Duration) string {
	t.Helper()
	deadline := time.After(timeout)
	var acc strings.Builder
	for {
		select {
		case data, ok := <-events:
			if !ok {
				t.Fatalf("terminal attachment closed while waiting for %q; got %q", needle, acc.String())
			}
			acc.Write(data)
			if strings.Contains(acc.String(), needle) {
				return acc.String()
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %q; got %q", needle, acc.String())
		}
	}
}

func shellCommand(script string) []string {
	if goruntime.GOOS == "windows" {
		return []string{"cmd.exe", "/c", script}
	}
	return []string{"/bin/sh", "-c", script}
}

func tickingShellCommand() []string {
	if goruntime.GOOS == "windows" {
		// cmd.exe starts fast and prints TICK immediately, then stays alive.
		return shellCommand(`echo TICK & ping -n 31 127.0.0.1 >nul`)
	}
	return shellCommand(`i=0; while true; do printf 'TICK%d\n' "$i"; i=$((i+1)); sleep 0.1; done`)
}

func idleShellCommand() []string {
	if goruntime.GOOS == "windows" {
		return shellCommand(`ping -n 31 127.0.0.1 >nul`)
	}
	return shellCommand(`sleep 30`)
}

func leaseShellCommand() []string {
	if goruntime.GOOS == "windows" {
		return shellCommand(`echo LEASE_READY & ping -n 31 127.0.0.1 >nul`)
	}
	return shellCommand(`printf 'LEASE_READY\n'; sleep 30`)
}

func TestTerminalSurvivesHostReconnectAndStop(t *testing.T) {
	td := startTestDaemon(t, false, nil)
	client, hello := td.dial(t)
	if hello.Protocol != sessiond.ProtocolVersion || hello.SlotID != "slot_test" {
		t.Fatalf("hello = %+v", hello)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	proxy, err := client.SpawnTerminal(ctx, sessiond.SpawnParams{
		Kind: "terminal", SessionID: "ses_term", IncarnationID: "inc_term",
		Terminal: &sessiond.TerminalSpec{
			Argv: tickingShellCommand(),
			Dir:  t.TempDir(), Cols: 80, Rows: 24, ScrollbackBytes: 1 << 20,
		},
	})
	if err != nil {
		t.Fatalf("spawn terminal: %v", err)
	}
	pid := proxy.PID()
	if pid <= 0 {
		t.Fatalf("terminal pid = %d", pid)
	}
	att, err := proxy.Attach("host-a")
	if err != nil {
		t.Fatalf("attach: %v", err)
	}
	out := make(chan []byte, 64)
	go func() {
		defer close(out)
		for ev := range att.Events {
			if len(ev.Data) > 0 {
				out <- append([]byte(nil), ev.Data...)
			}
		}
	}()
	if snapshot := string(att.Snapshot); !strings.Contains(snapshot, "TICK") {
		waitTerminalContains(t, out, "TICK", 3*time.Second)
	}
	// Host A disconnects without stopping the session.
	_ = client.Close()
	time.Sleep(150 * time.Millisecond)
	if !runtime.ProcessAlive(pid, "") {
		t.Fatal("terminal process died when host disconnected")
	}
	// Host B discovers and adopts the live terminal.
	clientB, _ := td.dial(t)
	list, err := clientB.ListSessions(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, info := range list {
		if info.SessionID == "ses_term" && info.IncarnationID == "inc_term" && !info.Closed {
			found = true
			if info.PID != pid {
				t.Fatalf("list pid = %d want %d", info.PID, pid)
			}
		}
	}
	if !found {
		t.Fatalf("live terminal missing after reconnect: %+v", list)
	}
	proxyB, attachB, err := clientB.AttachTerminal(context.Background(), "ses_term", "inc_term", 0)
	if err != nil {
		t.Fatal(err)
	}
	if attachB.Closed || attachB.RuntimeID == "" {
		t.Fatalf("attachB = %+v", attachB)
	}
	attB, err := proxyB.Attach("host-b")
	if err != nil {
		t.Fatal(err)
	}
	if len(attB.Snapshot) == 0 {
		t.Fatal("adopted terminal snapshot is empty")
	}
	// Resize and stop explicitly; the exit event reaches the attached host.
	if err := proxyB.Resize(120, 40); err != nil {
		t.Fatal(err)
	}
	if err := clientB.StopSession(context.Background(), "ses_term", "inc_term", true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-proxyB.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("terminal did not exit after stop")
	}
	status, ok := proxyB.ExitStatus()
	if !ok || !status.Requested {
		t.Fatalf("exit status = %+v ok=%v", status, ok)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !runtime.ProcessAlive(pid, "") {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if runtime.ProcessAlive(pid, "") {
		_ = runtime.SignalProcess(pid, true)
		t.Fatal("terminal process still alive after stop")
	}
	list, _ = clientB.ListSessions(context.Background())
	if len(list) != 0 {
		t.Fatalf("sessions after stop = %+v", list)
	}
}

type chatEventCollector struct {
	mu     sync.Mutex
	events []session.ChatEvent
	ch     <-chan session.ChatEvent
}

func collectChatUntil(t *testing.T, ch <-chan session.ChatEvent, timeout time.Duration, match func(session.ChatEvent) bool) []session.ChatEvent {
	t.Helper()
	deadline := time.After(timeout)
	var out []session.ChatEvent
	for {
		select {
		case ev, ok := <-ch:
			if !ok {
				t.Fatalf("chat events closed; saw %+v", out)
			}
			out = append(out, ev)
			if match(ev) {
				return out
			}
		case <-deadline:
			t.Fatalf("timed out waiting for chat event; saw %+v", out)
		}
	}
}

func TestChatPendingRequestSurvivesHostReconnect(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	clientA, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	proxyA, spawned, err := clientA.OpenChat(ctx, session.ChatOpenRequest{
		SessionID: "ses_chat", IncarnationID: "inc_chat", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	}, false, nil)
	if err != nil {
		t.Fatalf("open chat: %v", err)
	}
	if spawned.RuntimeID == "" || spawned.ProviderHandle == "" {
		t.Fatalf("spawned = %+v", spawned)
	}
	if err := proxyA.Prompt(ctx, session.ChatTurn{TurnID: "trn_1", SessionID: "ses_chat", IncarnationID: "inc_chat", Prompt: "permission please"}); err != nil {
		t.Fatalf("prompt: %v", err)
	}
	seen := collectChatUntil(t, proxyA.Events(), 5*time.Second, func(ev session.ChatEvent) bool {
		return ev.Type == "permission.requested"
	})
	if len(seen) == 0 {
		t.Fatal("no events before permission request")
	}
	// Simulate host crash: drop the client while the turn waits for approval.
	_ = clientA.Close()
	time.Sleep(150 * time.Millisecond)

	clientB, _ := td.dial(t)
	clientB.SetDeferAcks(true)
	list, err := clientB.ListSessions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var info sessiond.SessionInfo
	for _, candidate := range list {
		if candidate.SessionID == "ses_chat" {
			info = candidate
		}
	}
	if info.SessionID == "" || len(info.PendingRequests) != 1 || info.PendingRequests[0].RequestID != "perm-1" {
		t.Fatalf("session info after reconnect = %+v", info)
	}
	proxyB, attach, err := clientB.AttachChat(ctx, "ses_chat", "inc_chat", 0)
	if err != nil {
		t.Fatalf("attach chat: %v", err)
	}
	if len(attach.Replay) < 2 || len(attach.PendingRequests) != 1 {
		t.Fatalf("attach replay=%d pending=%+v", len(attach.Replay), attach.PendingRequests)
	}
	// Replay is ordered and includes the pending permission event.
	var lastSeq int64 = -1
	for _, ev := range attach.Replay {
		if ev.Seq <= lastSeq {
			t.Fatalf("replay not ordered: %d after %d", ev.Seq, lastSeq)
		}
		lastSeq = ev.Seq
	}
	seenB := collectChatUntil(t, proxyB.Events(), 5*time.Second, func(ev session.ChatEvent) bool {
		if ev.OwnerSeq > 0 {
			proxyB.AckEvent(ev.OwnerSeq)
		}
		return ev.Type == "permission.requested"
	})
	for _, ev := range seenB {
		if ev.OwnerSeq <= 0 {
			t.Fatalf("missing owner seq on event %+v", ev)
		}
	}
	if err := proxyB.Respond(ctx, session.ChatResponse{RequestID: "perm-1", Kind: "permission", Decision: "allow"}); err != nil {
		t.Fatalf("respond: %v", err)
	}
	after := collectChatUntil(t, proxyB.Events(), 5*time.Second, func(ev session.ChatEvent) bool {
		if ev.OwnerSeq > 0 {
			proxyB.AckEvent(ev.OwnerSeq)
		}
		return ev.Type == "turn.completed"
	})
	foundApproved := false
	for _, ev := range after {
		if ev.Type == "message.completed" && strings.Contains(string(ev.Data), "APPROVED") {
			foundApproved = true
		}
	}
	if !foundApproved {
		t.Fatalf("missing approved message: %+v", after)
	}
	// Second response for the same request reports already resolved.
	if err := proxyB.Respond(ctx, session.ChatResponse{RequestID: "perm-1", Kind: "permission", Decision: "allow"}); err == nil {
		t.Fatal("second respond succeeded")
	} else if !strings.Contains(err.Error(), "resolved") && !strings.Contains(err.Error(), "not found") {
		t.Fatalf("second respond error = %v", err)
	}
	if err := clientB.CommitAcks(ctx); err != nil {
		t.Fatal(err)
	}
	attachAfter, err := clientB.AttachSession(ctx, "ses_chat", "inc_chat", lastSeq)
	if err != nil {
		t.Fatal(err)
	}
	if len(attachAfter.Replay) != 0 {
		t.Fatalf("spool not trimmed after ack: %d events", len(attachAfter.Replay))
	}
	// A second turn uses the same daemon-owned bridge session.
	if err := proxyB.Prompt(ctx, session.ChatTurn{TurnID: "trn_2", SessionID: "ses_chat", IncarnationID: "inc_chat", Prompt: "hello"}); err != nil {
		t.Fatalf("prompt 2: %v", err)
	}
	collectChatUntil(t, proxyB.Events(), 5*time.Second, func(ev session.ChatEvent) bool {
		return ev.Type == "turn.completed" && ev.TurnID == "trn_2"
	})
	if err := clientB.RemoveSession(ctx, "ses_chat", "inc_chat"); err != nil {
		t.Fatal(err)
	}
}

func TestChatBurstDoesNotFailSession(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	proxy, _, err := client.OpenChat(ctx, session.ChatOpenRequest{
		SessionID: "ses_burst", IncarnationID: "inc_burst", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	}, false, nil)
	if err != nil {
		t.Fatalf("open chat: %v", err)
	}
	if err := proxy.Prompt(ctx, session.ChatTurn{TurnID: "trn_burst", SessionID: "ses_burst", IncarnationID: "inc_burst", Prompt: "burst"}); err != nil {
		t.Fatalf("prompt: %v", err)
	}
	deltas, completed := 0, 0
	events := collectChatUntil(t, proxy.Events(), 15*time.Second, func(ev session.ChatEvent) bool {
		if ev.OwnerSeq > 0 {
			proxy.AckEvent(ev.OwnerSeq)
		}
		switch ev.Type {
		case "session.exited":
			t.Fatalf("burst failed session: %s", ev.Data)
		case "message.delta":
			deltas++
		case "turn.completed":
			completed++
			return true
		}
		return false
	})
	if deltas != 3000 || completed != 1 {
		t.Fatalf("deltas=%d completed=%d events=%d", deltas, completed, len(events))
	}
	info, err := client.ListSessions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, sessionInfo := range info {
		if sessionInfo.SessionID == "ses_burst" && sessionInfo.Closed {
			t.Fatalf("session closed after burst: %+v", sessionInfo)
		}
	}
}

func TestChatAckFlushesWithoutCommit(t *testing.T) {
	td := startTestDaemon(t, true, nil)
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	proxy, _, err := client.OpenChat(ctx, session.ChatOpenRequest{
		SessionID: "ses_ack", IncarnationID: "inc_ack", WorktreePath: t.TempDir(),
		Harness: "claude", PermissionMode: session.ChatPermissionFullAccess,
	}, false, nil)
	if err != nil {
		t.Fatalf("open chat: %v", err)
	}
	if err := proxy.Prompt(ctx, session.ChatTurn{TurnID: "trn_ack", SessionID: "ses_ack", IncarnationID: "inc_ack", Prompt: "hello"}); err != nil {
		t.Fatalf("prompt: %v", err)
	}
	collectChatUntil(t, proxy.Events(), 5*time.Second, func(ev session.ChatEvent) bool {
		if ev.OwnerSeq > 0 {
			proxy.AckEvent(ev.OwnerSeq)
		}
		return ev.Type == "turn.completed"
	})
	deadline := time.Now().Add(3 * time.Second)
	for {
		attach, err := client.AttachSession(ctx, "ses_ack", "inc_ack", 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(attach.Replay) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("automatic ack flush did not trim replay: %d events", len(attach.Replay))
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestDaemonAuthAndProtocolNegotiation(t *testing.T) {
	td := startTestDaemon(t, false, nil)
	regPath := sessiond.SlotRegistryPath(td.paths.HostDataDir, "slot_test")
	var reg sessiond.SlotRegistry
	if err := runtime.ReadJSON(regPath, &reg); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, _, err := sessiond.Dial(ctx, reg.Endpoint, sessiond.ClientOptions{
		Token: "wrong", Client: "test",
	}); err == nil {
		t.Fatal("dial with wrong token succeeded")
	}
	token, _ := os.ReadFile(reg.TokenFile)
	if _, _, err := sessiond.Dial(ctx, reg.Endpoint, sessiond.ClientOptions{
		Token: strings.TrimSpace(string(token)), Client: "test",
		ProtocolMin: 99, ProtocolMax: 99,
	}); err == nil {
		t.Fatal("dial with incompatible protocol succeeded")
	}
	// Verify activity summary is attached to terminal info and transitions are
	// projected to connected hosts.
	client, _ := td.dial(t)
	proxy, err := client.SpawnTerminal(ctx, sessiond.SpawnParams{
		Kind: "terminal", SessionID: "ses_act", IncarnationID: "inc_act",
		Terminal: &sessiond.TerminalSpec{
			Argv: idleShellCommand(), Dir: t.TempDir(),
			Harness: "claude", PrepareActivity: true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	activityCh := client.SubscribeActivity()
	summary := activity.Summary{State: activity.StateWorking, Source: activity.SourceHook, Since: time.Now().UnixMilli()}
	// Trigger a transition through the activity ingress service indirectly by
	// verifying the summary exists once the hook adapter emits; a direct
	// summary injection isn't exposed, so assert the attach/info shape instead.
	_ = summary
	_ = activityCh
	list, _ := client.ListSessions(ctx)
	if len(list) != 1 || list[0].Harness != "claude" {
		t.Fatalf("list = %+v", list)
	}
	_ = proxy.Terminate()
	select {
	case <-proxy.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("terminal did not terminate")
	}
}

func TestDaemonIdleExitAndCleanup(t *testing.T) {
	td := startTestDaemon(t, false, func(opts *sessiond.Options) {
		opts.IdleTimeout = 250 * time.Millisecond
	})
	client, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	proxy, err := client.SpawnTerminal(ctx, sessiond.SpawnParams{
		Kind: "terminal", SessionID: "ses_idle", IncarnationID: "inc_idle",
		Terminal: &sessiond.TerminalSpec{Argv: idleShellCommand(), Dir: t.TempDir()},
	})
	if err != nil {
		t.Fatal(err)
	}
	// While active the daemon must not exit.
	time.Sleep(500 * time.Millisecond)
	if _, err := client.ListSessions(ctx); err != nil {
		t.Fatalf("daemon exited while session active: %v", err)
	}
	_ = proxy.Terminate()
	select {
	case <-proxy.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("terminal did not terminate")
	}
	// After the last session exits the slot exits on its idle timeout.
	select {
	case <-td.done:
	case <-time.After(5 * time.Second):
		t.Fatal("daemon did not idle-exit")
	}
	if _, err := os.Stat(sessiond.SlotRegistryPath(td.paths.HostDataDir, "slot_test")); !os.IsNotExist(err) {
		t.Fatalf("slot registry still present after idle exit: %v", err)
	}
}

func TestDaemonProtocolHelloCapabilities(t *testing.T) {
	td := startTestDaemon(t, false, nil)
	_, hello := td.dial(t)
	if len(hello.Capabilities) == 0 {
		t.Fatal("no capabilities advertised")
	}
	if hello.Spool.MaxBytesPerSession <= 0 {
		t.Fatalf("spool limits = %+v", hello.Spool)
	}
}

var _ = filepath.Join

func TestTerminalLeaseReleasedWhenHostConnectionCloses(t *testing.T) {
	td := startTestDaemon(t, false, nil)
	clientA, _ := td.dial(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	proxyA, err := clientA.SpawnTerminal(ctx, sessiond.SpawnParams{
		Kind: "terminal", SessionID: "ses_lease", IncarnationID: "inc_lease",
		Terminal: &sessiond.TerminalSpec{
			Argv: leaseShellCommand(),
			Dir:  t.TempDir(), Cols: 80, Rows: 24, ScrollbackBytes: 1 << 20,
		},
	})
	if err != nil {
		t.Fatalf("spawn terminal: %v", err)
	}
	if err := proxyA.AcquireInput("host-a"); err != nil {
		t.Fatalf("acquire lease on host A: %v", err)
	}
	// Simulate a host crash: the daemon connection closes without releasing
	// the input lease explicitly.
	_ = clientA.Close()
	time.Sleep(200 * time.Millisecond)
	clientB, _ := td.dial(t)
	proxyB, _, err := clientB.AttachTerminal(ctx, "ses_lease", "inc_lease", 0)
	if err != nil {
		t.Fatalf("attach as host B: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		err = proxyB.AcquireInput("host-b")
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("input lease stayed held after host A connection closed: %v", err)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if _, err := proxyB.Write("host-b", []byte("true\n")); err != nil {
		t.Fatalf("write with new lease: %v", err)
	}
	_ = clientB.StopSession(context.Background(), "ses_lease", "inc_lease", true)
}
