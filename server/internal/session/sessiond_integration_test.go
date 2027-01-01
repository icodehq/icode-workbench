package session_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

// TestSessiondHelperBridge is an in-test JSON-RPC bridge process for the
// session.Service integration tests. It speaks the same wire as icode-bridge.
func TestSessiondHelperBridge(t *testing.T) {
	if os.Getenv("GO_WANT_SESSIOND_HELPER_BRIDGE") != "1" {
		return
	}
	runSessiondHelperBridge()
	os.Exit(0)
}

func runSessiondHelperBridge() {
	control := os.Getenv("GO_SESSIOND_HELPER_CONTROL")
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
	resumeShouldFail := func() bool {
		if control == "" {
			return false
		}
		data, err := os.ReadFile(control)
		return err == nil && strings.TrimSpace(string(data)) == "fail-resume"
	}
	for scanner.Scan() {
		var frame map[string]any
		if json.Unmarshal(scanner.Bytes(), &frame) != nil {
			continue
		}
		method, _ := frame["method"].(string)
		id, hasID := frame["id"]
		if !hasID {
			continue
		}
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
			if method == "session.resume" && resumeShouldFail() {
				write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{
					"code": -32000, "message": "Antigravity exited with code 1",
				}})
				continue
			}
			// Sequence numbers restart per incarnation, like the real bridge.
			seqs[sessionID] = 0
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"sessionId": sessionID, "providerHandle": "handle-1",
				"capabilities": map[string]any{"prompt": true},
			}})
			event(sessionID, "", "session.status", map[string]any{"state": "active", "providerHandle": "handle-1"})
		case "session.prompt":
			turnID, _ := params["turnId"].(string)
			input, _ := params["input"].(map[string]any)
			text, _ := input["text"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"turnId": turnID}})
			event(sessionID, turnID, "turn.started", map[string]any{})
			if strings.Contains(text, "trigger-session-exit") {
				event(sessionID, "", "session.exited", map[string]any{
					"reason": "icode-bridge exited: exit status 1",
				})
				continue
			}
			if strings.Contains(text, "trigger-bridge-crash") {
				os.Exit(1)
			}
			event(sessionID, turnID, "message.completed", map[string]any{"messageId": "msg-" + turnID, "text": "OK"})
			event(sessionID, turnID, "turn.completed", map[string]any{"stopReason": "end_turn"})
		case "session.setPermissionMode":
			mode, _ := params["mode"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"mode": mode, "applied": true}})
		case "commands.list":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"commands": []any{}}})
		case "turn.cancel":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		case "session.close":
			seqs[sessionID] = 0
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		default:
			write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{
				"code": -32601, "message": "method not found: " + method,
			}})
		}
	}
}

// sessiondChatRuntime adapts a sessiond slot client to session.ChatRuntime so
// the real session.Service drives a real sessiond daemon and bridge process.
type sessiondChatRuntime struct{ client *sessiond.Client }

func (r sessiondChatRuntime) Start(context.Context) error { return nil }

func (r sessiondChatRuntime) Adapters() []session.ChatAdapterInfo {
	return []session.ChatAdapterInfo{{
		Harness: "claude",
		PermissionModes: []session.ChatPermissionMode{
			session.ChatPermissionAsk, session.ChatPermissionAcceptEdits,
			session.ChatPermissionAuto, session.ChatPermissionFullAccess,
		},
		PermissionModeControl: session.ChatPermissionAdapter,
		Steer:                 true,
		Images:                true,
		Commands:              true,
	}}
}

func (r sessiondChatRuntime) Open(ctx context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	proxy, _, err := r.client.OpenChat(ctx, req, false, nil)
	if err != nil {
		return nil, err
	}
	return proxy, nil
}

func (r sessiondChatRuntime) Resume(ctx context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	proxy, _, err := r.client.OpenChat(ctx, req, true, nil)
	if err != nil {
		return nil, err
	}
	return proxy, nil
}

func (r sessiondChatRuntime) Close(context.Context) error { return nil }

type sessiondTestEnv struct {
	service      *session.Service
	store        *hostdata.Store
	client       *sessiond.Client
	control      string
	worktreeID   string
	worktreePath string
}

func newSessiondTestEnv(t *testing.T) *sessiondTestEnv {
	t.Helper()
	root := t.TempDir()
	profile := filepath.Join(root, "profile")
	hostData := filepath.Join(profile, "host")
	if err := os.MkdirAll(hostData, 0o700); err != nil {
		t.Fatal(err)
	}
	control := filepath.Join(root, "bridge-control")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	const slotID = "slot_session_test"
	daemon, err := sessiond.New(sessiond.Options{
		HostDataDir: hostData, RuntimeRoot: filepath.Join(root, "runtime"),
		SlotID: slotID, Version: "1.0.0", IdleTimeout: 2 * time.Minute,
		BridgeCommand: []string{exe, "-test.run=TestSessiondHelperBridge", "--"},
		BridgeEnv:     []string{"GO_WANT_SESSIOND_HELPER_BRIDGE=1", "GO_SESSIOND_HELPER_CONTROL=" + control},
	})
	if err != nil {
		t.Fatal(err)
	}
	daemonCtx, cancel := context.WithCancel(context.Background())
	daemonDone := make(chan struct{})
	go func() {
		defer close(daemonDone)
		_ = daemon.Start(daemonCtx)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-daemonDone:
		case <-time.After(5 * time.Second):
		}
	})
	registryPath := sessiond.SlotRegistryPath(hostData, slotID)
	deadline := time.Now().Add(5 * time.Second)
	var reg sessiond.SlotRegistry
	for {
		if err := runtime.ReadJSON(registryPath, &reg); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("sessiond slot registry did not appear")
		}
		time.Sleep(20 * time.Millisecond)
	}
	token, err := os.ReadFile(reg.TokenFile)
	if err != nil {
		t.Fatal(err)
	}
	dialCtx, dialCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer dialCancel()
	client, _, err := sessiond.Dial(dialCtx, reg.Endpoint, sessiond.ClientOptions{
		Token: strings.TrimSpace(string(token)), Client: "session-test",
		ClientVersion: "1.0.0", HostID: "hst_session_test",
		ProtocolMin: sessiond.ProtocolVersion, ProtocolMax: sessiond.ProtocolVersion,
	})
	if err != nil {
		t.Fatalf("dial sessiond: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	dataDir := filepath.Join(root, "data")
	store, err := hostdata.Open(filepath.Join(root, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	worktreePath := t.TempDir()
	now := time.Now().UTC()
	repo := hostdata.Repository{
		ID: "repo_sessiond", Path: worktreePath, PathKey: hostdata.PathKey(worktreePath),
		Name: "sessiond", DefaultBranch: "main", CreatedAt: now, UpdatedAt: now,
	}
	primary := hostdata.Worktree{
		ID: "wt_sessiond", RepoID: repo.ID, Kind: hostdata.WorktreeKindPrimary,
		Path: worktreePath, PathKey: hostdata.PathKey(worktreePath), Branch: "main",
		BaseRef: "main", BaseOID: "0123456789abcdef0123456789abcdef01234567",
		State: hostdata.WorktreeStateReady, CreatedAt: now, UpdatedAt: now,
	}
	if err := store.WithTx(context.Background(), func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(context.Background(), repo, primary)
	}); err != nil {
		t.Fatal(err)
	}
	service, err := session.New(session.Options{
		DataDir: dataDir, Store: store,
		Worktrees:       e2eWorktrees{target: hostdata.WorktreeTarget{ID: primary.ID, Path: worktreePath}},
		HarnessDetector: e2eDetector{id: "claude", argv: []string{"fake-agent"}},
		Chat:            sessiondChatRuntime{client: client},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	return &sessiondTestEnv{
		service: service, store: store, client: client, control: control,
		worktreeID: primary.ID, worktreePath: worktreePath,
	}
}

func (e *sessiondTestEnv) createChat(t *testing.T) session.Snapshot {
	t.Helper()
	result, err := e.service.Create(context.Background(), session.CreateRequest{
		WorktreeID: e.worktreeID, Harness: "claude", Kind: session.KindChat,
		PermissionMode: session.ChatPermissionFullAccess,
	})
	if err != nil {
		t.Fatalf("create chat: %v", err)
	}
	if result.Session.State != session.StateLive {
		t.Fatalf("created chat state = %s", result.Session.State)
	}
	return result.Session
}

func (e *sessiondTestEnv) promptAndComplete(t *testing.T, sessionID, text string) {
	t.Helper()
	turnID, err := e.service.PromptChat(context.Background(), sessionID, text)
	if err != nil {
		t.Fatalf("prompt %q: %v", text, err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		page, err := e.service.ChatHistory(context.Background(), sessionID, 0, 50)
		if err == nil {
			for _, turn := range page.Turns {
				if turn.TurnID == turnID && turn.State == "completed" {
					return
				}
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("turn %s did not complete: %+v %v", turnID, page.Turns, err)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

// waitClientSeesClosed polls the client's own close latch for the incarnation
// until the session.closed notification has been processed on this connection.
func waitClientSeesClosed(t *testing.T, client *sessiond.Client, sessionID, incarnationID string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		raw, unsubscribe, closed := client.SubscribeRaw(sessionID, incarnationID, 0, nil)
		unsubscribe()
		go func() {
			for range raw {
			}
		}()
		if closed {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("client did not observe session.closed")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Stopping a chat and resuming the same session ID over a real sessiond slot
// connection must work repeatedly (the incarnation-safe stream fix).
func TestServiceChatResumeAfterCloseOverRealSessiond(t *testing.T) {
	env := newSessiondTestEnv(t)
	ctx := context.Background()
	created := env.createChat(t)
	sessionID := created.ID
	env.promptAndComplete(t, sessionID, "first")
	for cycle := 1; cycle <= 2; cycle++ {
		stopped, err := env.service.Stop(ctx, sessionID)
		if err != nil {
			t.Fatalf("cycle %d stop: %v", cycle, err)
		}
		if stopped.State != session.StateExited || !stopped.ExitRequested {
			t.Fatalf("cycle %d stopped = %+v", cycle, stopped)
		}
		waitClientSeesClosed(t, env.client, sessionID, stopped.IncarnationID)
		resumed, err := env.service.Resume(ctx, sessionID)
		if err != nil {
			t.Fatalf("cycle %d resume: %v", cycle, err)
		}
		if resumed.Session.State != session.StateLive {
			t.Fatalf("cycle %d resumed state = %s", cycle, resumed.Session.State)
		}
		if resumed.Session.IncarnationID == stopped.IncarnationID {
			t.Fatalf("cycle %d incarnation was not replaced", cycle)
		}
		env.promptAndComplete(t, sessionID, fmt.Sprintf("cycle-%d", cycle))
	}
}

// A genuine resume failure over the real daemon returns the real cause, keeps
// the row consistent with it, leaves no live daemon chat behind, and does not
// poison a later resume.
func TestServiceResumeFailureOverRealSessiondKeepsRealError(t *testing.T) {
	env := newSessiondTestEnv(t)
	ctx := context.Background()
	created := env.createChat(t)
	sessionID := created.ID
	env.promptAndComplete(t, sessionID, "first")
	stopped, err := env.service.Stop(ctx, sessionID)
	if err != nil {
		t.Fatalf("stop: %v", err)
	}
	waitClientSeesClosed(t, env.client, sessionID, stopped.IncarnationID)
	if err := os.WriteFile(env.control, []byte("fail-resume"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = env.service.Resume(ctx, sessionID)
	var launchErr *session.LaunchError
	if !errors.As(err, &launchErr) {
		t.Fatalf("resume error = %v, want *session.LaunchError", err)
	}
	if launchErr.Err == nil || !strings.Contains(launchErr.Err.Error(), "Antigravity exited with code 1") {
		t.Fatalf("launch cause = %v", launchErr.Err)
	}
	if strings.Contains(err.Error(), "lost live transition") {
		t.Fatalf("fabricated transition error leaked: %v", err)
	}
	snapshot, getErr := env.service.Get(ctx, sessionID)
	if getErr != nil {
		t.Fatal(getErr)
	}
	if snapshot.State != session.StateFailed || snapshot.Error == nil ||
		snapshot.Error.Code != "launch_failed" || snapshot.Error.Message != launchErr.Err.Error() {
		t.Fatalf("row = %+v error=%+v launch=%v", snapshot, snapshot.Error, launchErr.Err)
	}
	list, err := env.client.ListSessions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, info := range list {
		if info.SessionID == sessionID && !info.Closed {
			t.Fatalf("live daemon chat remained behind failed launch: %+v", info)
		}
	}
	// Clear the bridge control and verify the failure did not poison resume.
	if err := os.WriteFile(env.control, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}
	resumed, err := env.service.Resume(ctx, sessionID)
	if err != nil {
		t.Fatalf("resume after failure: %v", err)
	}
	if resumed.Session.State != session.StateLive {
		t.Fatalf("resumed state = %s", resumed.Session.State)
	}
	env.promptAndComplete(t, sessionID, "after-failure")
}

func waitSessiondRowState(t *testing.T, env *sessiondTestEnv, sessionID string, state hostdata.SessionState) hostdata.Session {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	var last hostdata.Session
	var lastErr error
	for {
		last, lastErr = env.store.Sessions().Get(context.Background(), sessionID)
		if lastErr == nil && last.State == state {
			return last
		}
		if time.Now().After(deadline) {
			t.Fatalf("session %s did not reach %s: row=%+v err=%v", sessionID, state, last, lastErr)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func waitDaemonChatClosed(t *testing.T, env *sessiondTestEnv, sessionID, incarnationID string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		list, err := env.client.ListSessions(context.Background())
		if err == nil {
			found := false
			closed := false
			for _, info := range list {
				if info.SessionID == sessionID && info.IncarnationID == incarnationID {
					found = true
					closed = info.Closed
				}
			}
			if !found || closed {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("daemon chat %s/%s did not close", sessionID, incarnationID)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func waitTerminalChatCleanup(t *testing.T, env *sessiondTestEnv, sessionID string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		ownerGone := false
		if _, err := env.store.SessionOwner().Get(context.Background(), sessionID); err != nil {
			ownerGone = true
		}
		daemonClosed := true
		if list, err := env.client.ListSessions(context.Background()); err == nil {
			for _, info := range list {
				if info.SessionID == sessionID && !info.Closed {
					daemonClosed = false
					break
				}
			}
		} else {
			daemonClosed = false
		}
		if ownerGone && daemonClosed {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("terminal chat cleanup incomplete for %s: ownerGone=%v daemonClosed=%v",
				sessionID, ownerGone, daemonClosed)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

// A bridge-side session.exited event over the real sessiond must fail the row
// with its real reason, close the daemon/bridge chat, clear runtime and owner
// binding, and leave the session resumable.
func TestServiceBridgeSessionExitedCleansUpAndResumesOverRealSessiond(t *testing.T) {
	env := newSessiondTestEnv(t)
	ctx := context.Background()
	created := env.createChat(t)
	sessionID := created.ID
	env.promptAndComplete(t, sessionID, "first")

	if _, err := env.service.PromptChat(ctx, sessionID, "trigger-session-exit"); err != nil {
		t.Fatalf("trigger prompt: %v", err)
	}
	row := waitSessiondRowState(t, env, sessionID, hostdata.SessionStateFailed)
	if row.Error == nil || row.Error.Code != "bridge_exited" ||
		row.Error.Message != "icode-bridge exited: exit status 1" {
		t.Fatalf("failed row = %+v error=%+v", row, row.Error)
	}
	if strings.Contains(row.Error.Message, "lost live transition") {
		t.Fatalf("fabricated error stored: %+v", row.Error)
	}
	waitTerminalChatCleanup(t, env, sessionID)
	waitDaemonChatClosed(t, env, sessionID, created.IncarnationID)

	resumed, err := env.service.Resume(ctx, sessionID)
	if err != nil {
		t.Fatalf("resume after session.exited: %v", err)
	}
	if resumed.Session.State != session.StateLive || resumed.Session.IncarnationID == created.IncarnationID {
		t.Fatalf("resumed = %+v", resumed.Session)
	}
	if owner, err := env.store.SessionOwner().Get(ctx, sessionID); err != nil ||
		owner.IncarnationID != resumed.Session.IncarnationID {
		t.Fatalf("owner after resume = %+v err=%v", owner, err)
	}
	env.promptAndComplete(t, sessionID, "after-failure")
}

// A real bridge process exit (agentbridge fail path) leaves the row failed
// with the bridge error, the daemon/bridge chat closed, and no runtime or
// owner binding behind; a later resume works after the restart backoff.
func TestServiceBridgeExitCleansUpAndResumesOverRealSessiond(t *testing.T) {
	env := newSessiondTestEnv(t)
	ctx := context.Background()
	created := env.createChat(t)
	sessionID := created.ID
	env.promptAndComplete(t, sessionID, "first")

	if _, err := env.service.PromptChat(ctx, sessionID, "trigger-bridge-crash"); err != nil {
		t.Logf("trigger prompt ended with %v", err)
	}
	row := waitSessiondRowState(t, env, sessionID, hostdata.SessionStateFailed)
	const wantReason = "icode-bridge exited: exit status 1"
	if row.Error == nil || row.Error.Code != "bridge_exited" || row.Error.Message != wantReason {
		t.Fatalf("failed row = %+v error=%+v, want reason %q", row, row.Error, wantReason)
	}
	waitTerminalChatCleanup(t, env, sessionID)
	waitDaemonChatClosed(t, env, sessionID, created.IncarnationID)

	// The supervisor backs off bridge restarts for one second after a crash.
	time.Sleep(1200 * time.Millisecond)
	resumed, err := env.service.Resume(ctx, sessionID)
	if err != nil {
		t.Fatalf("resume after bridge exit: %v", err)
	}
	if resumed.Session.State != session.StateLive || resumed.Session.IncarnationID == created.IncarnationID {
		t.Fatalf("resumed = %+v", resumed.Session)
	}
	if owner, err := env.store.SessionOwner().Get(ctx, sessionID); err != nil ||
		owner.IncarnationID != resumed.Session.IncarnationID {
		t.Fatalf("owner after resume = %+v err=%v", owner, err)
	}
	env.promptAndComplete(t, sessionID, "after-bridge-exit")
}

// Stopping a chat over the real daemon clears the runtime and owner binding,
// is idempotent, and can be resumed afterwards.
func TestServiceStopClearsRuntimeAndOwnerOverRealSessiond(t *testing.T) {
	env := newSessiondTestEnv(t)
	ctx := context.Background()
	created := env.createChat(t)
	sessionID := created.ID
	env.promptAndComplete(t, sessionID, "first")

	stopped, err := env.service.Stop(ctx, sessionID)
	if err != nil {
		t.Fatalf("stop: %v", err)
	}
	if stopped.State != session.StateExited || !stopped.ExitRequested || stopped.Error != nil {
		t.Fatalf("stopped = %+v", stopped)
	}
	waitTerminalChatCleanup(t, env, sessionID)
	waitDaemonChatClosed(t, env, sessionID, created.IncarnationID)

	again, err := env.service.Stop(ctx, sessionID)
	if err != nil {
		t.Fatalf("second stop: %v", err)
	}
	if again.State != session.StateExited || !again.ExitRequested || again.Error != nil {
		t.Fatalf("second stop = %+v", again)
	}
	resumed, err := env.service.Resume(ctx, sessionID)
	if err != nil {
		t.Fatalf("resume after stop: %v", err)
	}
	if resumed.Session.State != session.StateLive || resumed.Session.IncarnationID == created.IncarnationID {
		t.Fatalf("resumed = %+v", resumed.Session)
	}
	if owner, err := env.store.SessionOwner().Get(ctx, sessionID); err != nil ||
		owner.IncarnationID != resumed.Session.IncarnationID {
		t.Fatalf("owner after resume = %+v err=%v", owner, err)
	}
	env.promptAndComplete(t, sessionID, "after-stop")
}
