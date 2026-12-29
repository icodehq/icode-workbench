package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func newDispatchTestServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	app, err := New(Options{
		DataDir: t.TempDir(), MasterKey: bytes.Repeat([]byte{7}, 32),
		AdminToken: "admin_test", DispatchPollInterval: time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	server := httptest.NewServer(app.Handler())
	t.Cleanup(server.Close)
	return app, server
}

func connectFakeHost(t *testing.T, app *Server, serverURL, hostID, hostToken string,
	handler func(context.Context, string, json.RawMessage) (any, error)) *protocol.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(serverURL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: handler,
		})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.CloseNow)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !app.hosts.IsOnline(hostID) {
		if time.Now().After(deadline) {
			t.Fatal("host did not come online")
		}
		time.Sleep(10 * time.Millisecond)
	}
	return conn
}

func botCLIHTTP(t *testing.T, server *httptest.Server, token, method, path string, body any) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

type fakeTargetHost struct {
	mu                 sync.Mutex
	startParams        []protocol.WorkerStartParams
	sendParams         []protocol.WorkerSendParams
	stopSessions       []string
	removeWorktrees    []protocol.WorktreeRemoveParams
	removeWorktreeErr  error
	worktreeRemoveErrs map[string]error
	removeSessions     []string
	sessionGone        bool
	worktrees          []protocol.WorktreeSnapshot
	worktreeID         string
	branchDeleteError  string
	turnID             string
	turnState          string
	turnError          string
	report             string
	sessionState       string
	activity           string
	requests           []protocol.ChatRequestSnapshot
	respondPermissions []protocol.SessionRespondPermissionParams
	respondQuestions   []protocol.SessionRespondQuestionParams
	activities         []protocol.SessionChatActivityParams
	gitStatus          protocol.GitStatusResult
}

func newFakeTargetHost() *fakeTargetHost {
	return &fakeTargetHost{
		sessionState: "live", activity: "working",
		turnID: "trn_work_1", turnState: "streaming",
		worktreeID: "wt_work",
		worktrees: []protocol.WorktreeSnapshot{
			{ID: "wt_primary", RepoID: "repo_1", Kind: "primary", Path: "/work/icode", Branch: "main", State: "ready"},
			{ID: "wt_work", RepoID: "repo_1", Kind: "managed", Path: "/work/wt_work", Branch: "icode/wt_work", State: "ready"},
			{ID: "wt_existing", RepoID: "repo_1", Kind: "managed", Path: "/work/wt_existing", Branch: "icode/existing", State: "ready"},
			{ID: "wt_other", RepoID: "repo_other", Kind: "managed", Path: "/work/wt_other", Branch: "icode/other", State: "ready"},
		},
	}
}

func (f *fakeTargetHost) session() protocol.SessionSnapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sessionLocked()
}

func (f *fakeTargetHost) sessionLocked() protocol.SessionSnapshot {
	return protocol.SessionSnapshot{
		ID: "ses_work", WorktreeID: f.worktreeID, Title: "Worker", Kind: "chat",
		Harness: "claude", State: f.sessionState,
		Activity: protocol.ActivitySummary{State: f.activity},
	}
}

func (f *fakeTargetHost) handler(_ context.Context, method string, params json.RawMessage) (any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch method {
	case protocol.MethodRepoList:
		return protocol.RepoListResult{Repositories: []protocol.RepoSnapshot{{
			ID: "repo_1", Name: "iCode", Path: "/work/icode", DefaultBranch: "main", Available: true,
		}}}, nil
	case protocol.MethodRepoGet:
		var req protocol.RepoIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		if req.RepoID != "repo_1" {
			return nil, protocol.Errorf(protocol.ErrRepoNotFound, "repo not found")
		}
		return protocol.RepoSnapshot{
			ID: "repo_1", Name: "iCode", Path: "/work/icode", DefaultBranch: "main", Available: true,
		}, nil
	case protocol.MethodWorktreeList:
		var req protocol.WorktreeListParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		out := make([]protocol.WorktreeSnapshot, 0, len(f.worktrees))
		for _, wt := range f.worktrees {
			if req.RepoID == "" || wt.RepoID == req.RepoID {
				out = append(out, wt)
			}
		}
		return protocol.WorktreeListResult{Worktrees: out}, nil
	case protocol.MethodWorkerStart:
		var req protocol.WorkerStartParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.startParams = append(f.startParams, req)
		wt := protocol.WorktreeSnapshot{
			ID: "wt_work", RepoID: req.RepoID, Kind: "managed", Path: "/work/wt_work",
			Branch: "icode/wt_work", State: "ready",
		}
		if req.WorktreeID != "" {
			for _, candidate := range f.worktrees {
				if candidate.ID == req.WorktreeID {
					wt = candidate
					break
				}
			}
		}
		f.worktreeID = wt.ID
		f.turnID = "trn_work_1"
		f.turnState = "streaming"
		f.turnError = ""
		f.report = ""
		f.sessionState = "live"
		f.activity = "working"
		return protocol.WorkerStartResult{
			Worktree: wt,
			Session:  f.sessionLocked(),
			TurnID:   f.turnID,
		}, nil
	case protocol.MethodWorkerSend:
		var req protocol.WorkerSendParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.sendParams = append(f.sendParams, req)
		f.turnID = "trn_work_2"
		f.turnState = "streaming"
		f.turnError = ""
		f.report = ""
		f.sessionState = "live"
		f.activity = "working"
		return protocol.WorkerSendResult{Session: f.sessionLocked(), TurnID: f.turnID}, nil
	case protocol.MethodWorkerStop:
		var req protocol.WorkerStopParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.stopSessions = append(f.stopSessions, req.SessionID)
		if f.sessionGone {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		f.sessionState = "exited"
		f.activity = "idle"
		return f.sessionLocked(), nil
	case protocol.MethodSessionRemove:
		var req protocol.SessionIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.removeSessions = append(f.removeSessions, req.SessionID)
		if f.sessionGone {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		return protocol.RemoveSessionResult{SessionID: req.SessionID}, nil
	case protocol.MethodSessionGet:
		if f.sessionGone {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		return f.sessionLocked(), nil
	case protocol.MethodWorktreeRemove:
		var req protocol.WorktreeRemoveParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.removeWorktrees = append(f.removeWorktrees, req)
		if f.worktreeRemoveErrs != nil {
			if err, ok := f.worktreeRemoveErrs[req.WorktreeID]; ok {
				return nil, err
			}
		}
		if f.removeWorktreeErr != nil {
			return nil, f.removeWorktreeErr
		}
		return protocol.RemoveWorktreeResult{
			WorktreeID: req.WorktreeID, BranchDeleteError: f.branchDeleteError,
		}, nil
	case protocol.MethodSessionRespondPermission:
		var req protocol.SessionRespondPermissionParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.respondPermissions = append(f.respondPermissions, req)
		if !f.resolveRequest(req.RequestID, map[string]any{"requestId": req.RequestID, "decision": req.Decision}) {
			return nil, protocol.Errorf(protocol.ErrChatRequestResolved, "request already resolved")
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionRespondQuestion:
		var req protocol.SessionRespondQuestionParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.respondQuestions = append(f.respondQuestions, req)
		if !f.resolveRequest(req.RequestID, map[string]any{"requestId": req.RequestID, "answers": req.Answers}) {
			return nil, protocol.Errorf(protocol.ErrChatRequestResolved, "request already resolved")
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodGitStatus:
		return f.gitStatus, nil
	case protocol.MethodSessionChatActivity:
		var req protocol.SessionChatActivityParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.activities = append(f.activities, req)
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionChatHistory:
		turn := protocol.ChatTurnSnapshot{
			TurnID: f.turnID, State: f.turnState, Prompt: "brief",
			ErrorCode: f.turnError, ErrorMessage: f.turnError,
		}
		var items []protocol.ChatItemSnapshot
		if f.report != "" {
			payload, _ := json.Marshal(map[string]any{"messageId": "m1", "text": f.report})
			items = append(items, protocol.ChatItemSnapshot{
				Ordinal: 1, TurnID: f.turnID, Kind: "message.completed", Payload: payload,
			})
		}
		requests := append([]protocol.ChatRequestSnapshot(nil), f.requests...)
		return protocol.SessionChatHistoryResult{
			Turns: []protocol.ChatTurnSnapshot{turn}, Items: items, Requests: requests,
		}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func (f *fakeTargetHost) completeTurn(report string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.turnState = "completed"
	f.report = report
	f.sessionState = "live"
	f.activity = "idle"
	f.requests = nil
}

func (f *fakeTargetHost) failTurn(message string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.turnState = "failed"
	f.turnError = message
	f.sessionState = "live"
	f.activity = "error"
	f.requests = nil
}

func (f *fakeTargetHost) setWaiting(reason string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.turnState = "waiting_input"
	f.sessionState = "live"
	f.activity = "waiting"
	f.requests = []protocol.ChatRequestSnapshot{{
		RequestID: "req_1", TurnID: f.turnID, Kind: reason, State: "pending",
	}}
}

func (f *fakeTargetHost) setPendingRequest(kind, payload string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.turnState = "waiting_input"
	f.sessionState = "live"
	f.activity = "waiting"
	f.requests = []protocol.ChatRequestSnapshot{{
		RequestID: "req_1", TurnID: f.turnID, Kind: kind, State: "pending",
		Payload: json.RawMessage(payload),
	}}
}

func (f *fakeTargetHost) resolveRequest(requestID string, response map[string]any) bool {
	for index := range f.requests {
		if f.requests[index].RequestID != requestID || f.requests[index].State != "pending" {
			continue
		}
		raw, _ := json.Marshal(response)
		f.requests[index].State = "answered"
		f.requests[index].Response = raw
		f.turnState = "streaming"
		f.activity = "working"
		return true
	}
	return false
}

func (f *fakeTargetHost) setRunning() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.turnState = "streaming"
	f.sessionState = "live"
	f.activity = "working"
	f.requests = nil
}

func (f *fakeTargetHost) statusSnapshot() (string, string, []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.turnState, f.activity, append([]string(nil), f.stopSessions...)
}

type fakeBotHost struct {
	mu                   sync.Mutex
	wakeParams           []protocol.BotWakeParams
	wakeResults          []protocol.BotWakeResult
	deleteCalls          int
	botGets              int
	coordinatorApprovals bool
	activities           []protocol.SessionChatActivityParams
}

func (f *fakeBotHost) handler(_ context.Context, method string, params json.RawMessage) (any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch method {
	case protocol.MethodBotGet:
		f.botGets++
		return protocol.BotSnapshot{
			ID: "bot_nova", Name: "Nova", Harness: "claude", PermissionMode: "ask",
			Model: "claude-sonnet-4-5", WorkspacePath: "/data/bots/bot_nova",
			CoordinatorApprovals: f.coordinatorApprovals,
		}, nil
	case protocol.MethodSessionChatActivity:
		var req protocol.SessionChatActivityParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.activities = append(f.activities, req)
		return map[string]any{"ok": true}, nil
	case protocol.MethodBotChats:
		return protocol.BotChatsResult{Sessions: []protocol.SessionSnapshot{{
			ID: "ses_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
			Kind: "chat", Harness: "claude", State: "live",
		}}}, nil
	case protocol.MethodBotWake:
		var req protocol.BotWakeParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, err
		}
		f.wakeParams = append(f.wakeParams, req)
		if len(f.wakeResults) > 0 {
			result := f.wakeResults[0]
			f.wakeResults = f.wakeResults[1:]
			return result, nil
		}
		return protocol.BotWakeResult{Delivered: true, TurnID: "trn_wake"}, nil
	case protocol.MethodBotDelete:
		f.deleteCalls++
		return protocol.BotDeleteResult{Deleted: true}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func (f *fakeBotHost) wakeCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.wakeParams)
}

func (f *fakeBotHost) lastWake() protocol.BotWakeParams {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.wakeParams[len(f.wakeParams)-1]
}

func setupDispatchEnv(t *testing.T) (*Server, *httptest.Server, *fakeBotHost, *fakeTargetHost, string, string, string) {
	t.Helper()
	app, server := newDispatchTestServer(t)
	botHostID, botHostToken := enrollHost(t, server)
	targetHostID, targetHostToken := enrollHost(t, server)
	botHost := &fakeBotHost{}
	target := newFakeTargetHost()
	botConn := connectFakeHost(t, app, server.URL, botHostID, botHostToken, botHost.handler)
	connectFakeHost(t, app, server.URL, targetHostID, targetHostToken, target.handler)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var minted protocol.BotCLITokenResult
	if err := botConn.Call(ctx, protocol.MethodHostBotCLIToken,
		protocol.BotCLITokenParams{BotID: "bot_nova", ChatID: "ses_home"}, &minted); err != nil {
		t.Fatalf("mint bot token: %v", err)
	}
	if minted.Token == "" || !strings.HasPrefix(minted.Token, "bcl_") {
		t.Fatalf("minted token = %+v", minted)
	}
	return app, server, botHost, target, botHostID, targetHostID, minted.Token
}

func decodeWorker(t *testing.T, data []byte) WorkerSnapshot {
	t.Helper()
	var response struct {
		Worker WorkerSnapshot `json:"worker"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatalf("decode worker: %v (%s)", err, data)
	}
	return response.Worker
}

func decodeWorkerList(t *testing.T, data []byte) []WorkerSnapshot {
	t.Helper()
	var response struct {
		Workers []WorkerSnapshot `json:"workers"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatalf("decode workers: %v (%s)", err, data)
	}
	return response.Workers
}

func decodeWorkerCleanup(t *testing.T, data []byte) (WorkerSnapshot, []string) {
	t.Helper()
	var response struct {
		Worker   WorkerSnapshot `json:"worker"`
		Warnings []string       `json:"warnings,omitempty"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatalf("decode cleanup: %v (%s)", err, data)
	}
	return response.Worker, response.Warnings
}

func TestBotWorkerDispatchLifecycle(t *testing.T) {
	app, server, botHost, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()

	if status, _ := botCLIHTTP(t, server, "bcl_bad", http.MethodGet, "/v1/bot/workers", nil); status != http.StatusUnauthorized {
		t.Fatalf("bad token status = %d", status)
	}
	status, body := botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/repos", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "repo_1") || !strings.Contains(string(body), "iCode") {
		t.Fatalf("repo list: %d %s", status, body)
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1",
		"title": "Fix login", "prompt": "Fix the login redirect and add a test.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	started := decodeWorker(t, body)
	if !strings.HasPrefix(started.ID, "wrk_") || started.Status != "running" ||
		started.HostID != targetHostID || started.RepoName != "iCode" ||
		started.WorktreeID != "wt_work" || started.Branch != "icode/wt_work" ||
		started.SessionID != "ses_work" || started.TurnID != "trn_work_1" {
		t.Fatalf("started = %+v", started)
	}
	target.mu.Lock()
	if len(target.startParams) != 1 {
		t.Fatalf("start params = %+v", target.startParams)
	}
	startedParams := target.startParams[0]
	target.mu.Unlock()
	if startedParams.Harness != "claude" || startedParams.PermissionMode != "ask" ||
		startedParams.Model != "claude-sonnet-4-5" || startedParams.Prompt != "Fix the login redirect and add a test." {
		t.Fatalf("worker start params = %+v", startedParams)
	}

	// The UI route lists the same worker.
	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers", nil)
	if status != http.StatusOK {
		t.Fatalf("ui worker list: %d %s", status, body)
	}
	if listed := decodeWorkerList(t, body); len(listed) != 1 || listed[0].ID != started.ID {
		t.Fatalf("ui workers = %+v", listed)
	}

	target.completeTurn("Changed the redirect and added a test.")
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers/"+started.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get worker: %d %s", status, body)
	}
	completed := decodeWorker(t, body)
	if completed.Status != "completed" || completed.Report != "Changed the redirect and added a test." || completed.EndedAt == nil {
		t.Fatalf("completed worker = %+v", completed)
	}
	target.mu.Lock()
	if len(target.stopSessions) != 1 || target.stopSessions[0] != "ses_work" {
		t.Fatalf("stop calls = %+v", target.stopSessions)
	}
	target.mu.Unlock()
	pending, err := app.store.listPendingBotMail(ctx, 10)
	if err != nil || len(pending) != 1 || pending[0].Kind != "worker_completed" ||
		!strings.Contains(pending[0].Body, "Changed the redirect and added a test.") {
		t.Fatalf("pending mail = %+v, %v", pending, err)
	}
	app.dispatches.deliverPendingMail(ctx)
	if botHost.wakeCount() != 1 {
		t.Fatalf("wake count = %d", botHost.wakeCount())
	}
	wake := botHost.lastWake()
	if wake.BotID != "bot_nova" || wake.ChatID != "ses_home" || wake.Origin != "worker" ||
		wake.OriginRef != started.ID || !strings.Contains(wake.Text, "Changed the redirect and added a test.") {
		t.Fatalf("wake = %+v", wake)
	}
	pending, _ = app.store.listPendingBotMail(ctx, 10)
	if len(pending) != 0 {
		t.Fatalf("mail not delivered: %+v", pending)
	}

	// Follow-up resumes/completes and produces a second report wake.
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+started.ID+"/send",
		map[string]any{"prompt": "Also test the mobile flow."})
	if status != http.StatusOK {
		t.Fatalf("send: %d %s", status, body)
	}
	afterSend := decodeWorker(t, body)
	if afterSend.Status != "running" || afterSend.TurnID != "trn_work_2" || afterSend.Prompt != "Also test the mobile flow." {
		t.Fatalf("after send = %+v", afterSend)
	}
	target.mu.Lock()
	if len(target.sendParams) != 1 || target.sendParams[0].Prompt != "Also test the mobile flow." {
		t.Fatalf("send params = %+v", target.sendParams)
	}
	target.mu.Unlock()
	target.completeTurn("Mobile flow covered with a test.")
	app.dispatches.pollActiveWorkers(ctx)
	app.dispatches.deliverPendingMail(ctx)
	if botHost.wakeCount() != 2 || !strings.Contains(botHost.lastWake().Text, "Mobile flow covered with a test.") {
		t.Fatalf("second wake = %+v", botHost.wakeParams)
	}

	// Stopping an active worker records stopped and sends no report.
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+started.ID+"/send",
		map[string]any{"prompt": "Start a long task."})
	if status != http.StatusOK {
		t.Fatalf("send long: %d %s", status, body)
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+started.ID+"/stop", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("stop: %d %s", status, body)
	}
	stopped := decodeWorker(t, body)
	if stopped.Status != "stopped" {
		t.Fatalf("stopped = %+v", stopped)
	}
	app.dispatches.pollActiveWorkers(ctx)
	app.dispatches.deliverPendingMail(ctx)
	if botHost.wakeCount() != 2 {
		t.Fatalf("stop should not wake the bot: %d", botHost.wakeCount())
	}
}

func TestBotWorkerCleanup(t *testing.T) {
	app, server, _, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Fix login", "prompt": "Fix it.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	worker := decodeWorker(t, body)
	cleanupPath := "/v1/hosts/" + botHostID + "/bots/bot_nova/workers/" + worker.ID + "/cleanup"

	// Active workers reject cleanup and never touch the host.
	status, body = adminDo(t, server, http.MethodPost, cleanupPath, map[string]any{"deleteBranch": true})
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrInvalidRequest) {
		t.Fatalf("active cleanup: %d %s", status, body)
	}
	target.setWaiting("permission")
	app.dispatches.pollActiveWorkers(ctx)
	status, body = adminDo(t, server, http.MethodPost, cleanupPath, nil)
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrInvalidRequest) {
		t.Fatalf("waiting cleanup: %d %s", status, body)
	}
	target.mu.Lock()
	if len(target.removeWorktrees) != 0 {
		t.Fatalf("active cleanup called host: %+v", target.removeWorktrees)
	}
	target.mu.Unlock()

	// A settled worker cleans up its session and worktree on the worker host.
	target.completeTurn("Done.")
	app.dispatches.pollActiveWorkers(ctx)
	status, body = adminDo(t, server, http.MethodPost, cleanupPath, map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("cleanup: %d %s", status, body)
	}
	cleaned := decodeWorker(t, body)
	if cleaned.CleanedAt == nil || cleaned.Status != "completed" ||
		cleaned.Report != "Done." || cleaned.WorktreeID != "wt_work" {
		t.Fatalf("cleaned worker = %+v", cleaned)
	}
	target.mu.Lock()
	removals := append([]protocol.WorktreeRemoveParams(nil), target.removeWorktrees...)
	target.mu.Unlock()
	if len(removals) != 1 || removals[0].WorktreeID != "wt_work" ||
		!removals[0].DeleteBranch || !removals[0].RemoveSessions {
		t.Fatalf("removal params = %+v", removals)
	}
	cleanedAt := *cleaned.CleanedAt

	// Repeating cleanup is idempotent and does not call the host again.
	status, body = adminDo(t, server, http.MethodPost, cleanupPath, nil)
	if status != http.StatusOK {
		t.Fatalf("repeat cleanup: %d %s", status, body)
	}
	again := decodeWorker(t, body)
	if again.CleanedAt == nil || !again.CleanedAt.Equal(cleanedAt) {
		t.Fatalf("repeat cleanup = %+v, first = %s", again, cleanedAt)
	}
	target.mu.Lock()
	if len(target.removeWorktrees) != 1 {
		t.Fatalf("repeat cleanup called host: %+v", target.removeWorktrees)
	}
	target.mu.Unlock()

	// Cleaned workers cannot be continued.
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+worker.ID+"/send", map[string]any{"prompt": "More."})
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrInvalidRequest) {
		t.Fatalf("send cleaned worker: %d %s", status, body)
	}

	// Lists carry cleanedAt for the UI.
	status, body = adminDo(t, server, http.MethodGet, "/v1/hosts/"+botHostID+"/bots/bot_nova/workers", nil)
	if status != http.StatusOK {
		t.Fatalf("list workers: %d %s", status, body)
	}
	listed := decodeWorkerList(t, body)
	if len(listed) != 1 || listed[0].CleanedAt == nil || !listed[0].CleanedAt.Equal(cleanedAt) {
		t.Fatalf("listed workers = %+v", listed)
	}

	// A worker without a worktree cannot be cleaned.
	now := time.Now().UTC()
	noWorktree := BotDispatch{
		ID: "wrk_nowt", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		Title: "No worktree", Prompt: "Work.", Status: botDispatchStopped,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, noWorktree); err != nil {
		t.Fatal(err)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/wrk_nowt/cleanup", map[string]any{})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "no worktree") {
		t.Fatalf("no worktree cleanup: %d %s", status, body)
	}

	// A worktree that is already gone still marks the worker cleaned so
	// cleanup stays idempotent after a manual removal.
	missingWorktree := BotDispatch{
		ID: "wrk_missing_wt", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_missing", Title: "Missing", Prompt: "Work.",
		Status: botDispatchFailed, Error: "failed", CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, missingWorktree); err != nil {
		t.Fatal(err)
	}
	target.mu.Lock()
	target.removeWorktreeErr = protocol.Errorf(protocol.ErrWorktreeNotFound, "worktree not found")
	target.mu.Unlock()
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/wrk_missing_wt/cleanup", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("missing worktree cleanup: %d %s", status, body)
	}
	if missing := decodeWorker(t, body); missing.CleanedAt == nil {
		t.Fatalf("missing worktree cleanup worker = %+v", missing)
	}
	target.mu.Lock()
	target.removeWorktreeErr = nil
	target.mu.Unlock()
	rec, err := app.store.getBotDispatch(ctx, "wrk_missing_wt")
	if err != nil || rec.CleanedAt == nil {
		t.Fatalf("missing worktree cleanup record = %+v, %v", rec, err)
	}

	// Other host errors still fail and leave the worker uncleaned.
	otherErr := BotDispatch{
		ID: "wrk_error_wt", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_error", Title: "Error", Prompt: "Work.",
		Status: botDispatchStopped, CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, otherErr); err != nil {
		t.Fatal(err)
	}
	target.mu.Lock()
	target.removeWorktreeErr = protocol.Errorf(protocol.ErrWorktreeHasSessions, "worktree still has sessions")
	target.mu.Unlock()
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/wrk_error_wt/cleanup", map[string]any{})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrWorktreeHasSessions) {
		t.Fatalf("failed worktree cleanup: %d %s", status, body)
	}
	target.mu.Lock()
	target.removeWorktreeErr = nil
	target.mu.Unlock()
	rec, err = app.store.getBotDispatch(ctx, "wrk_error_wt")
	if err != nil || rec.CleanedAt != nil {
		t.Fatalf("failed cleanup record = %+v, %v", rec, err)
	}

	// An offline worker host reports host_offline.
	offlineHostID, _ := enrollHost(t, server)
	offline := BotDispatch{
		ID: "wrk_offline", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: offlineHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_offline", Title: "Offline", Prompt: "Work.",
		Status: botDispatchStopped, CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, offline); err != nil {
		t.Fatal(err)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/wrk_offline/cleanup", map[string]any{})
	if status != http.StatusServiceUnavailable || !strings.Contains(string(body), protocol.ErrHostOffline) {
		t.Fatalf("offline cleanup: %d %s", status, body)
	}
}

func TestBotCLIWorkerCleanup(t *testing.T) {
	app, server, _, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Fix login", "prompt": "Fix it.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	settled := decodeWorker(t, body)
	target.completeTurn("Done.")
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Active", "prompt": "Still working.",
	})
	if status != http.StatusOK {
		t.Fatalf("start active: %d %s", status, body)
	}
	active := decodeWorker(t, body)

	removals := func() []protocol.WorktreeRemoveParams {
		t.Helper()
		target.mu.Lock()
		defer target.mu.Unlock()
		return append([]protocol.WorktreeRemoveParams(nil), target.removeWorktrees...)
	}

	// Active workers reject bot cleanup and never touch the host.
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+active.ID+"/cleanup", map[string]any{"deleteBranch": true})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "worker is still active") {
		t.Fatalf("active cleanup: %d %s", status, body)
	}
	if got := removals(); len(got) != 0 {
		t.Fatalf("active cleanup called host: %+v", got)
	}

	// A malformed body is rejected before touching the worker.
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+settled.ID+"/cleanup", map[string]any{"deleteBranch": "yes"})
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrInvalidRequest) {
		t.Fatalf("bad body cleanup: %d %s", status, body)
	}
	if got := removals(); len(got) != 0 {
		t.Fatalf("bad body cleanup called host: %+v", got)
	}

	now := time.Now().UTC()
	// Another Bot's worker is not visible through this token.
	foreign := BotDispatch{
		ID: "wrk_other_bot", BotHostID: botHostID, BotID: "bot_other", BotChatID: "ses_other",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_other", Title: "Other", Prompt: "Work.",
		Status: botDispatchStopped, CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, foreign); err != nil {
		t.Fatal(err)
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/wrk_other_bot/cleanup", map[string]any{})
	if status != http.StatusNotFound {
		t.Fatalf("foreign cleanup: %d %s", status, body)
	}
	if got := removals(); len(got) != 0 {
		t.Fatalf("foreign cleanup called host: %+v", got)
	}

	// A worktree already removed on the host still marks the worker cleaned.
	alreadyGone := BotDispatch{
		ID: "wrk_bot_missing", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_missing", Title: "Missing", Prompt: "Work.",
		Status: botDispatchFailed, Error: "failed", CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, alreadyGone); err != nil {
		t.Fatal(err)
	}
	target.mu.Lock()
	target.removeWorktreeErr = protocol.Errorf(protocol.ErrWorktreeNotFound, "worktree not found")
	target.mu.Unlock()
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/wrk_bot_missing/cleanup", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("missing worktree cleanup: %d %s", status, body)
	}
	if missing, _ := decodeWorkerCleanup(t, body); missing.CleanedAt == nil {
		t.Fatalf("missing worktree worker = %+v", missing)
	}
	target.mu.Lock()
	target.removeWorktreeErr = nil
	target.mu.Unlock()
	rec, err := app.store.getBotDispatch(ctx, "wrk_bot_missing")
	if err != nil || rec.CleanedAt == nil {
		t.Fatalf("missing worktree record = %+v, %v", rec, err)
	}

	// Other host RPC errors are not swallowed.
	hostError := BotDispatch{
		ID: "wrk_bot_error", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_error", Title: "Error", Prompt: "Work.",
		Status: botDispatchStopped, CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, hostError); err != nil {
		t.Fatal(err)
	}
	target.mu.Lock()
	target.removeWorktreeErr = protocol.Errorf(protocol.ErrWorktreeHasSessions, "worktree still has sessions")
	target.mu.Unlock()
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/wrk_bot_error/cleanup", map[string]any{})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrWorktreeHasSessions) {
		t.Fatalf("host error cleanup: %d %s", status, body)
	}
	target.mu.Lock()
	target.removeWorktreeErr = nil
	target.mu.Unlock()
	rec, err = app.store.getBotDispatch(ctx, "wrk_bot_error")
	if err != nil || rec.CleanedAt != nil {
		t.Fatalf("host error record = %+v, %v", rec, err)
	}

	// An offline worker host reports host_offline.
	offlineHostID, _ := enrollHost(t, server)
	offline := BotDispatch{
		ID: "wrk_bot_offline", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: offlineHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_offline", Title: "Offline", Prompt: "Work.",
		Status: botDispatchStopped, CreatedAt: now, UpdatedAt: now,
	}
	if err := app.store.insertBotDispatch(ctx, offline); err != nil {
		t.Fatal(err)
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/wrk_bot_offline/cleanup", map[string]any{})
	if status != http.StatusServiceUnavailable || !strings.Contains(string(body), protocol.ErrHostOffline) {
		t.Fatalf("offline cleanup: %d %s", status, body)
	}

	// Cleaning up a settled worker removes its session and worktree, forwards
	// deleteBranch, and marks the dispatch cleaned.
	before := len(removals())
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+settled.ID+"/cleanup", map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("bot cleanup: %d %s", status, body)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatalf("decode cleanup raw: %v (%s)", err, body)
	}
	if _, ok := raw["warnings"]; ok {
		t.Fatalf("cleanup without warnings returned warnings: %s", body)
	}
	cleaned := decodeWorker(t, body)
	if cleaned.CleanedAt == nil || cleaned.Status != "completed" || cleaned.Report != "Done." {
		t.Fatalf("cleaned worker = %+v", cleaned)
	}
	got := removals()
	if len(got) != before+1 {
		t.Fatalf("cleanup removals = %+v", got)
	}
	last := got[len(got)-1]
	if last.WorktreeID != "wt_work" || !last.DeleteBranch || !last.RemoveSessions {
		t.Fatalf("cleanup params = %+v", last)
	}
	rec, err = app.store.getBotDispatch(ctx, settled.ID)
	if err != nil || rec.CleanedAt == nil {
		t.Fatalf("cleaned record = %+v, %v", rec, err)
	}
	cleanedAt := *cleaned.CleanedAt

	// Repeating cleanup is idempotent and does not call the host again.
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+settled.ID+"/cleanup", nil)
	if status != http.StatusOK {
		t.Fatalf("repeat bot cleanup: %d %s", status, body)
	}
	again := decodeWorker(t, body)
	if again.CleanedAt == nil || !again.CleanedAt.Equal(cleanedAt) {
		t.Fatalf("repeat cleanup = %+v, first = %s", again, cleanedAt)
	}
	if got := removals(); len(got) != before+1 {
		t.Fatalf("repeat cleanup called host: %+v", got)
	}

	// A stopped worker cleaned without --delete-branch forwards false; an
	// empty body defaults to false.
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+active.ID+"/stop", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("stop active: %d %s", status, body)
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+active.ID+"/cleanup", nil)
	if status != http.StatusOK {
		t.Fatalf("keep branch cleanup: %d %s", status, body)
	}
	if stopped := decodeWorker(t, body); stopped.CleanedAt == nil || stopped.Status != "stopped" {
		t.Fatalf("stopped cleanup = %+v", stopped)
	}
	got = removals()
	if len(got) != before+2 {
		t.Fatalf("keep branch removals = %+v", got)
	}
	last = got[len(got)-1]
	if last.WorktreeID != "wt_work" || last.DeleteBranch || !last.RemoveSessions {
		t.Fatalf("keep branch params = %+v", last)
	}
}

func TestBotWorkerCleanupWarnings(t *testing.T) {
	app, server, _, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	now := time.Now().UTC()
	insert := func(id string) {
		t.Helper()
		if err := app.store.insertBotDispatch(ctx, BotDispatch{
			ID: id, BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
			TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
			WorktreeID: "wt_warn", Branch: "icode/wt_warn", Title: "Warn", Prompt: "Work.",
			Status: botDispatchCompleted, Report: "Done.", CreatedAt: now, UpdatedAt: now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	insert("wrk_warn_bot")
	insert("wrk_warn_user")
	target.mu.Lock()
	target.branchDeleteError = "the branch is not fully merged"
	target.mu.Unlock()
	defer func() {
		target.mu.Lock()
		target.branchDeleteError = ""
		target.mu.Unlock()
	}()

	status, body := botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/wrk_warn_bot/cleanup", map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("bot cleanup warning: %d %s", status, body)
	}
	cleaned, warnings := decodeWorkerCleanup(t, body)
	if cleaned.CleanedAt == nil || len(warnings) != 1 ||
		!strings.Contains(warnings[0], "icode/wt_warn") ||
		!strings.Contains(warnings[0], "the branch is not fully merged") {
		t.Fatalf("bot cleanup = %+v warnings=%q", cleaned, warnings)
	}
	rec, err := app.store.getBotDispatch(ctx, "wrk_warn_bot")
	if err != nil || rec.CleanedAt == nil {
		t.Fatalf("bot warning record = %+v, %v", rec, err)
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/wrk_warn_user/cleanup",
		map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("user cleanup warning: %d %s", status, body)
	}
	cleaned, warnings = decodeWorkerCleanup(t, body)
	if cleaned.CleanedAt == nil || len(warnings) != 1 ||
		!strings.Contains(warnings[0], "the branch is not fully merged") {
		t.Fatalf("user cleanup = %+v warnings=%q", cleaned, warnings)
	}
	rec, err = app.store.getBotDispatch(ctx, "wrk_warn_user")
	if err != nil || rec.CleanedAt == nil {
		t.Fatalf("user warning record = %+v, %v", rec, err)
	}
}

func TestBotWorkerWaitingBusyAndFailure(t *testing.T) {
	app, server, botHost, target, _, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	start := func(title string) WorkerSnapshot {
		t.Helper()
		status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
			"hostId": targetHostID, "repoId": "repo_1", "title": title, "prompt": "Do the work.",
		})
		if status != http.StatusOK {
			t.Fatalf("start %s: %d %s", title, status, body)
		}
		return decodeWorker(t, body)
	}
	first := start("Waiting worker")

	// A busy Bot chat leaves the waiting report pending for a later tick.
	target.setWaiting("permission")
	app.dispatches.pollActiveWorkers(ctx)
	status, body := botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers/"+first.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get waiting: %d %s", status, body)
	}
	if waiting := decodeWorker(t, body); waiting.Status != "waiting" || waiting.WaitReason != "permission" {
		t.Fatalf("waiting worker = %+v", waiting)
	}
	botHost.mu.Lock()
	botHost.wakeResults = []protocol.BotWakeResult{{Delivered: false, Reason: "busy"}}
	botHost.mu.Unlock()
	app.dispatches.deliverPendingMail(ctx)
	pending, _ := app.store.listPendingBotMail(ctx, 10)
	if len(pending) != 1 || pending[0].Kind != "worker_waiting" || !strings.Contains(pending[0].Body, "waiting (permission)") {
		t.Fatalf("waiting mail = %+v", pending)
	}
	app.dispatches.deliverPendingMail(ctx)
	pending, _ = app.store.listPendingBotMail(ctx, 10)
	if len(pending) != 0 || botHost.wakeCount() != 2 {
		t.Fatalf("busy retry pending=%+v wakes=%d", pending, botHost.wakeCount())
	}

	// Resolving the wait returns to running without another wake; a later
	// permission prompt notifies again once.
	target.setRunning()
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers/"+first.ID, nil)
	if status != http.StatusOK || decodeWorker(t, body).Status != "running" {
		t.Fatalf("resumed running: %d %s", status, body)
	}
	target.setWaiting("question")
	app.dispatches.pollActiveWorkers(ctx)
	pending, _ = app.store.listPendingBotMail(ctx, 10)
	if len(pending) != 1 || pending[0].Kind != "worker_waiting" {
		t.Fatalf("question mail = %+v", pending)
	}
	// Completing while mail is pending drops the stale wait mail and queues the report.
	target.completeTurn("Finished after questions.")
	app.dispatches.pollActiveWorkers(ctx)
	pending, _ = app.store.listPendingBotMail(ctx, 10)
	if len(pending) != 1 || pending[0].Kind != "worker_completed" {
		t.Fatalf("completion mail = %+v", pending)
	}
	app.dispatches.deliverPendingMail(ctx)
	if !strings.Contains(botHost.lastWake().Text, "Finished after questions.") {
		t.Fatalf("completion wake = %+v", botHost.lastWake())
	}

	// A failed turn becomes a failed worker and wakes the Bot with the error.
	second := start("Failing worker")
	target.failTurn("tests failed: exit status 1")
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers/"+second.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get failed: %d %s", status, body)
	}
	failed := decodeWorker(t, body)
	if failed.Status != "failed" || failed.Error != "tests failed: exit status 1" {
		t.Fatalf("failed worker = %+v", failed)
	}
	app.dispatches.deliverPendingMail(ctx)
	if !strings.Contains(botHost.lastWake().Text, "tests failed: exit status 1") {
		t.Fatalf("failure wake = %+v", botHost.lastWake())
	}
}

func TestBotWorkerConcurrencyLimitAndDeleteCleanup(t *testing.T) {
	app, server, botHost, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	start := func(title string) (int, []byte) {
		t.Helper()
		return botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
			"hostId": targetHostID, "repoId": "repo_1", "title": title, "prompt": "Work.",
		})
	}
	var ids []string
	for index := 0; index < maxActiveBotWorkers; index++ {
		status, body := start("Worker")
		if status != http.StatusOK {
			t.Fatalf("start %d: %d %s", index, status, body)
		}
		ids = append(ids, decodeWorker(t, body).ID)
	}
	status, body := start("Overflow")
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrWorkerLimit) {
		t.Fatalf("limit start: %d %s", status, body)
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+ids[0]+"/stop", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("stop one: %d %s", status, body)
	}
	status, body = start("Replacement")
	if status != http.StatusOK {
		t.Fatalf("replacement start: %d %s", status, body)
	}

	// Deleting the Bot stops active workers, keeps target worktrees/sessions,
	// removes dispatch tracking and revokes the CLI token.
	target.mu.Lock()
	beforeStops := len(target.stopSessions)
	target.mu.Unlock()
	status, body = adminDo(t, server, http.MethodDelete, "/v1/hosts/"+botHostID+"/bots/bot_nova", nil)
	if status != http.StatusOK {
		t.Fatalf("delete bot: %d %s", status, body)
	}
	botHost.mu.Lock()
	if botHost.deleteCalls != 1 {
		t.Fatalf("delete calls = %d", botHost.deleteCalls)
	}
	botHost.mu.Unlock()
	target.mu.Lock()
	afterStops := len(target.stopSessions)
	target.mu.Unlock()
	if afterStops-beforeStops < 2 {
		t.Fatalf("active workers were not stopped: before=%d after=%d", beforeStops, afterStops)
	}
	workers, err := app.store.listBotDispatchesForBot(ctx, botHostID, "bot_nova", 10)
	if err != nil || len(workers) != 0 {
		t.Fatalf("dispatches after delete = %+v, %v", workers, err)
	}
	if status, _ := botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers", nil); status != http.StatusUnauthorized {
		t.Fatalf("revoked token status = %d", status)
	}
}

func TestHostRevokeStopsBotWorkers(t *testing.T) {
	app, server, _, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Active", "prompt": "Work.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	worker := decodeWorker(t, body)
	status, body = adminDo(t, server, http.MethodDelete, "/v1/hosts/"+botHostID, nil)
	if status != http.StatusOK {
		t.Fatalf("revoke host: %d %s", status, body)
	}
	target.mu.Lock()
	stopped := append([]string(nil), target.stopSessions...)
	target.mu.Unlock()
	if len(stopped) != 1 || stopped[0] != "ses_work" {
		t.Fatalf("revoke stop calls = %v", stopped)
	}
	if rows, err := app.store.listBotDispatchesForBot(ctx, botHostID, "bot_nova", 10); err != nil || len(rows) != 0 {
		t.Fatalf("dispatches after revoke = %+v, %v", rows, err)
	}
	if _, err := app.store.getBotDispatch(ctx, worker.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("worker row after revoke = %v", err)
	}
	if status, _ := botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers", nil); status != http.StatusUnauthorized {
		t.Fatalf("token after revoke = %d", status)
	}
}
