package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestWorkerRequestSnapshotUserAnswerAndReceipt(t *testing.T) {
	app, server, botHost, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Fix timeout", "prompt": "Fix the session timeout.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	worker := decodeWorker(t, body)
	target.setPendingRequest("permission", `{"title":"Run the session tests?","command":"pnpm test --filter session","tool":"Bash"}`)
	app.dispatches.pollActiveWorkers(ctx)
	status, body = adminDo(t, server, http.MethodGet, "/v1/hosts/"+botHostID+"/bots/bot_nova/workers", nil)
	if status != http.StatusOK {
		t.Fatalf("list workers: %d %s", status, body)
	}
	listed := decodeWorkerList(t, body)
	if len(listed) != 1 || listed[0].Status != "waiting" || listed[0].PendingRequest == nil ||
		listed[0].PendingRequest.RequestID != "req_1" || listed[0].PendingRequest.Kind != "permission" ||
		!strings.Contains(string(listed[0].PendingRequest.Payload), "pnpm test") {
		t.Fatalf("pending snapshot = %+v", listed)
	}
	pending, _ := app.store.listPendingBotMail(ctx, 10)
	if len(pending) != 1 || pending[0].Kind != "worker_waiting" ||
		!strings.Contains(pending[0].Body, "Request: req_1") ||
		!strings.Contains(pending[0].Body, "worker deny") {
		t.Fatalf("request wake mail = %+v", pending)
	}
	app.dispatches.deliverPendingMail(ctx)
	if wake := botHost.lastWake(); wake.Origin != "worker_request" || !strings.Contains(wake.Text, "Run the session tests?") {
		t.Fatalf("wake = %+v", wake)
	}

	// The person answers while coordinator approvals are off.
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/"+worker.ID+"/respond",
		map[string]any{"requestId": "req_1", "decision": "allow"})
	if status != http.StatusOK {
		t.Fatalf("respond: %d %s", status, body)
	}
	answered := decodeWorker(t, body)
	if answered.Status != "running" || answered.PendingRequest != nil {
		t.Fatalf("answered snapshot = %+v", answered)
	}
	target.mu.Lock()
	permissions := append([]protocol.SessionRespondPermissionParams(nil), target.respondPermissions...)
	target.mu.Unlock()
	if len(permissions) != 1 || permissions[0].Decision != "allow" || permissions[0].RequestID != "req_1" {
		t.Fatalf("host permission responses = %+v", permissions)
	}
	app.dispatches.deliverPendingReceipts(ctx)
	botHost.mu.Lock()
	botActivities := append([]protocol.SessionChatActivityParams(nil), botHost.activities...)
	botHost.mu.Unlock()
	target.mu.Lock()
	workerActivities := append([]protocol.SessionChatActivityParams(nil), target.activities...)
	target.mu.Unlock()
	if len(botActivities) != 1 || !strings.Contains(string(botActivities[0].Payload), `"kind":"permission_decided"`) ||
		!strings.Contains(string(botActivities[0].Payload), `"actor":"you"`) {
		t.Fatalf("bot receipts = %+v", botActivities)
	}
	if len(workerActivities) != 1 {
		t.Fatalf("worker receipts = %+v", workerActivities)
	}

	// A second answer is rejected and does not emit another receipt.
	status, _ = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/"+worker.ID+"/respond",
		map[string]any{"requestId": "req_1", "decision": "deny"})
	if status == http.StatusOK {
		t.Fatal("second answer unexpectedly succeeded")
	}
	app.dispatches.deliverPendingReceipts(ctx)
	botHost.mu.Lock()
	defer botHost.mu.Unlock()
	if len(botHost.activities) != 1 {
		t.Fatalf("duplicate receipts delivered: %+v", botHost.activities)
	}
}

func TestCoordinatorQuestionAnswerDeferAndPermissionRules(t *testing.T) {
	app, server, botHost, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Refresh docs", "prompt": "Refresh the docs.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	worker := decodeWorker(t, body)

	// Question: Nova can answer from the task and gets a task-sourced receipt.
	target.setPendingRequest("question", `{"question":"Both paths?","options":[{"label":"Both"},{"label":"One"}]}`)
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+worker.ID+"/answer", map[string]any{
		"requestId": "req_1", "answer": "both paths", "reason": "task asks for both",
	})
	if status != http.StatusOK {
		t.Fatalf("coordinator answer: %d %s", status, body)
	}
	target.mu.Lock()
	questions := append([]protocol.SessionRespondQuestionParams(nil), target.respondQuestions...)
	target.mu.Unlock()
	if len(questions) != 1 || len(questions[0].Answers) != 1 || questions[0].Answers[0] != "both paths" {
		t.Fatalf("host question responses = %+v", questions)
	}
	app.dispatches.deliverPendingReceipts(ctx)
	botHost.mu.Lock()
	if len(botHost.activities) != 1 ||
		!strings.Contains(string(botHost.activities[0].Payload), `"kind":"question_answered"`) ||
		!strings.Contains(string(botHost.activities[0].Payload), `"actor":"bot"`) ||
		!strings.Contains(string(botHost.activities[0].Payload), `"source":"task"`) {
		t.Fatalf("question receipt = %+v", botHost.activities)
	}
	botHost.mu.Unlock()

	// Second question: Nova cannot answer and defers with a note.
	target.mu.Lock()
	target.turnState = "waiting_input"
	target.sessionState = "live"
	target.activity = "waiting"
	target.requests = []protocol.ChatRequestSnapshot{{
		RequestID: "req_2", TurnID: target.turnID, Kind: "question", State: "pending",
		Payload: json.RawMessage(`{"question":"Which endpoints?"}`),
	}}
	target.mu.Unlock()
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+worker.ID+"/defer", map[string]any{
		"requestId": "req_2", "reason": "Nova can't tell which endpoints",
	})
	if status != http.StatusOK {
		t.Fatalf("defer: %d %s", status, body)
	}
	if snap := decodeWorker(t, body); snap.PendingRequest == nil || snap.PendingRequest.CoordinatorNote == "" {
		t.Fatalf("deferred snapshot = %+v", snap)
	}

	// Permission with coordinator approvals off: approve rejected, deny allowed.
	target.mu.Lock()
	target.turnState = "waiting_input"
	target.sessionState = "live"
	target.activity = "waiting"
	target.requests = []protocol.ChatRequestSnapshot{{
		RequestID: "req_3", TurnID: target.turnID, Kind: "permission", State: "pending",
		Payload: json.RawMessage(`{"title":"Delete files?","command":"rm -rf build"}`),
	}}
	target.mu.Unlock()
	app.dispatches.pollActiveWorkers(ctx)
	status, _ = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+worker.ID+"/approve", map[string]any{
		"requestId": "req_3", "reason": "looks safe",
	})
	if status == http.StatusOK {
		t.Fatal("approve succeeded with coordinator approvals off")
	}
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+worker.ID+"/deny", map[string]any{
		"requestId": "req_3", "reason": "destructive",
	})
	if status != http.StatusOK {
		t.Fatalf("coordinator deny: %d %s", status, body)
	}

	// Permission with coordinator approvals on: approve allows once.
	botHost.mu.Lock()
	botHost.coordinatorApprovals = true
	botHost.mu.Unlock()
	target.mu.Lock()
	target.turnState = "waiting_input"
	target.sessionState = "live"
	target.activity = "waiting"
	target.requests = []protocol.ChatRequestSnapshot{{
		RequestID: "req_4", TurnID: target.turnID, Kind: "permission", State: "pending",
		Payload: json.RawMessage(`{"title":"Run tests","command":"pnpm test"}`),
	}}
	target.mu.Unlock()
	app.dispatches.pollActiveWorkers(ctx)
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+worker.ID+"/approve", map[string]any{
		"requestId": "req_4", "reason": "safe test command",
	})
	if status != http.StatusOK {
		t.Fatalf("coordinator approve: %d %s", status, body)
	}
	target.mu.Lock()
	permissions := append([]protocol.SessionRespondPermissionParams(nil), target.respondPermissions...)
	target.mu.Unlock()
	last := permissions[len(permissions)-1]
	if last.Decision != "allow" || last.RequestID != "req_4" {
		t.Fatalf("coordinator permission = %+v", last)
	}

	// Person-only prompts never wake Nova and reject CLI actions, but accept the person.
	target.mu.Lock()
	target.turnState = "waiting_input"
	target.sessionState = "live"
	target.activity = "waiting"
	target.requests = []protocol.ChatRequestSnapshot{{
		RequestID: "req_5", TurnID: target.turnID, Kind: "permission", State: "pending",
		Payload: json.RawMessage(`{"title":"Pay invoice","personOnly":true}`),
	}}
	target.mu.Unlock()
	app.dispatches.pollActiveWorkers(ctx)
	status, _ = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+worker.ID+"/approve", map[string]any{
		"requestId": "req_5", "reason": "try",
	})
	if status == http.StatusOK {
		t.Fatal("person-only prompt accepted by coordinator")
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/"+worker.ID+"/respond",
		map[string]any{"requestId": "req_5", "decision": "always"})
	if status != http.StatusOK {
		t.Fatalf("person allow-for-session: %d %s", status, body)
	}
}

func TestWorkerReportStatsAndStopReceipt(t *testing.T) {
	app, server, botHost, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Fix login", "prompt": "Fix login.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	target.mu.Lock()
	ten, two, five := 10, 2, 5
	target.gitStatus = protocol.GitStatusResult{
		Staged:    []protocol.GitStatusEntry{{Path: "server/auth.go", Additions: &ten, Deletions: &two}},
		Untracked: []protocol.GitStatusEntry{{Path: "server/auth_test.go", Additions: &five}},
	}
	target.mu.Unlock()
	target.completeTurn("Fixed the login redirect.")
	app.dispatches.pollActiveWorkers(ctx)
	status, body = adminDo(t, server, http.MethodGet, "/v1/hosts/"+botHostID+"/bots/bot_nova/workers", nil)
	if status != http.StatusOK {
		t.Fatalf("list workers: %d %s", status, body)
	}
	listed := decodeWorkerList(t, body)
	if len(listed) != 1 || listed[0].FilesChanged != 2 || listed[0].Additions != 15 || listed[0].Deletions != 2 {
		t.Fatalf("report stats = %+v", listed)
	}
	app.dispatches.deliverPendingMail(ctx)
	wake := botHost.lastWake()
	if !strings.Contains(wake.Text, "Changes: 2 files +15 -2") || !strings.Contains(wake.Text, "Duration:") {
		t.Fatalf("report wake = %+v", wake)
	}

	// Stopping a waiting worker queues a cancelled receipt.
	status, body = botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Docs", "prompt": "Update docs.",
	})
	if status != http.StatusOK {
		t.Fatalf("start second: %d %s", status, body)
	}
	second := decodeWorker(t, body)
	target.setPendingRequest("question", `{"question":"Which endpoints?"}`)
	app.dispatches.pollActiveWorkers(ctx)
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+botHostID+"/bots/bot_nova/workers/"+second.ID+"/stop", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("stop waiting: %d %s", status, body)
	}
	app.dispatches.deliverPendingReceipts(ctx)
	botHost.mu.Lock()
	activities := append([]protocol.SessionChatActivityParams(nil), botHost.activities...)
	botHost.mu.Unlock()
	foundStopped := false
	for _, activity := range activities {
		if strings.Contains(string(activity.Payload), `"kind":"worker_stopped"`) {
			foundStopped = true
		}
	}
	if !foundStopped {
		t.Fatalf("stopped receipt missing: %+v", activities)
	}
}

func TestWorkerLocalAnswerReconcilesReceipt(t *testing.T) {
	app, server, botHost, target, _, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": targetHostID, "repoId": "repo_1", "title": "Docs", "prompt": "Update docs.",
	})
	if status != http.StatusOK {
		t.Fatalf("start: %d %s", status, body)
	}
	worker := decodeWorker(t, body)
	target.setPendingRequest("question", `{"question":"Which endpoints?"}`)
	app.dispatches.pollActiveWorkers(ctx)
	target.mu.Lock()
	raw, _ := json.Marshal(map[string]any{"requestId": "req_1", "answers": []string{"Audit logs only"}})
	target.requests[0].State = "answered"
	target.requests[0].Response = raw
	target.turnState = "streaming"
	target.activity = "working"
	target.mu.Unlock()
	app.dispatches.pollActiveWorkers(ctx)
	status, body = adminDo(t, server, http.MethodGet, "/v1/hosts/"+targetHostID+"/bots/bot_nova/workers", nil)
	_ = status
	_ = body
	// The worker is back to running and a human-attributed receipt is queued.
	status, body = botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers/"+worker.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get worker: %d %s", status, body)
	}
	if snap := decodeWorker(t, body); snap.Status != "running" || snap.PendingRequest != nil {
		t.Fatalf("reconciled snapshot = %+v", snap)
	}
	app.dispatches.deliverPendingReceipts(ctx)
	botHost.mu.Lock()
	defer botHost.mu.Unlock()
	if len(botHost.activities) == 0 ||
		!strings.Contains(string(botHost.activities[0].Payload), `"kind":"question_answered"`) ||
		!strings.Contains(string(botHost.activities[0].Payload), `"actor":"you"`) {
		t.Fatalf("reconciled receipt = %+v", botHost.activities)
	}
}
