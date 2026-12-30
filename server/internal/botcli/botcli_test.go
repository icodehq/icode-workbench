package botcli

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func testEnv(serverURL string) func(string) string {
	values := map[string]string{
		"ICODE_API_URL":     serverURL,
		"ICODE_BOT_TOKEN":   "bcl_test",
		"ICODE_BOT_ID":      "bot_nova",
		"ICODE_BOT_CHAT_ID": "ses_home",
	}
	return func(key string) string { return values[key] }
}

func invoke(t *testing.T, env func(string) string, stdin string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := Run("test-version", args, env, strings.NewReader(stdin), &stdout, &stderr)
	return code, stdout.String(), stderr.String()
}

func TestCLIMissingTokenAndVersion(t *testing.T) {
	code, stdout, stderr := invoke(t, func(string) string { return "" }, "", "worker", "list")
	if code != 1 || !strings.Contains(stderr, "ICODE_BOT_TOKEN") {
		t.Fatalf("missing token: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	code, stdout, _ = invoke(t, func(string) string { return "" }, "", "version")
	if code != 0 || strings.TrimSpace(stdout) != "test-version" {
		t.Fatalf("version: code=%d stdout=%q", code, stdout)
	}
	code, stdout, _ = invoke(t, func(string) string { return "" }, "", "help")
	if code != 0 || !strings.Contains(stdout, "worker start") {
		t.Fatalf("help: code=%d stdout=%q", code, stdout)
	}
	if !strings.Contains(stdout, "--worktree") || !strings.Contains(stdout, "icode/<title-slug>") ||
		strings.Contains(stdout, "default icode/wt_*") {
		t.Fatalf("help text is stale: %q", stdout)
	}
}

func TestCLIWorkerCommands(t *testing.T) {
	var (
		mu          sync.Mutex
		startBody   map[string]any
		sendBody    map[string]any
		authHeader  string
		workerState = map[string]any{}
	)
	workerJSON := func(status, report string) map[string]any {
		return map[string]any{
			"id": "wrk_1", "botHostId": "h1", "botId": "bot_nova", "botChatId": "ses_home",
			"hostId": "h1", "hostName": "Laptop", "hostOnline": true,
			"repoId": "r1", "repoName": "Project", "worktreeId": "wt_1",
			"worktreePath": "/work/wt_1", "branch": "icode/wt_1",
			"sessionId": "ses_work", "turnId": "trn_1", "title": "Fix login",
			"prompt": "Do the thing", "harness": "claude", "status": status,
			"report": report, "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:01:00Z",
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		authHeader = r.Header.Get("Authorization")
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		path := r.URL.Path
		switch {
		case r.Method == http.MethodGet && path == "/v1/bot/repos":
			_ = json.NewEncoder(w).Encode(map[string]any{"hosts": []map[string]any{{
				"hostId": "h1", "hostName": "Laptop", "online": true,
				"repos": []map[string]any{{
					"id": "r1", "name": "Project", "path": "/work/project",
					"defaultBranch": "main", "available": true,
				}},
			}}})
		case r.Method == http.MethodPost && path == "/v1/bot/workers":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			startBody = body
			workerState = workerJSON("running", "")
			workerState["title"] = body["title"]
			workerState["prompt"] = body["prompt"]
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"worker": workerState})
		case r.Method == http.MethodGet && path == "/v1/bot/workers":
			_ = json.NewEncoder(w).Encode(map[string]any{"workers": []map[string]any{workerJSON("completed", "All done.")}})
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/send"):
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			sendBody = body
			workerState = workerJSON("running", "")
			workerState["prompt"] = body["prompt"]
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"worker": workerState})
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/stop"):
			_ = json.NewEncoder(w).Encode(map[string]any{"worker": workerJSON("stopped", "")})
		case r.Method == http.MethodGet && path == "/v1/bot/workers/wrk_1":
			_ = json.NewEncoder(w).Encode(map[string]any{"worker": workerJSON("completed", "All done.")})
		case r.Method == http.MethodGet && path == "/v1/bot/workers/missing":
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "not_found", "message": "not found"}})
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"error":{"code":"not_found","message":"not found"}}`)
		}
	}))
	defer server.Close()
	env := testEnv(server.URL)

	code, stdout, stderr := invoke(t, env, "", "repo", "list")
	if code != 0 || !strings.Contains(stdout, "Laptop (h1)") || !strings.Contains(stdout, "Project") ||
		!strings.Contains(stdout, "default: main") {
		t.Fatalf("repo list: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, env, "", "repo", "list", "--json")
	if code != 0 {
		t.Fatalf("repo list json: %d %s", code, stderr)
	}
	var repoJSON struct {
		Hosts []repoHost `json:"hosts"`
	}
	if err := json.Unmarshal([]byte(stdout), &repoJSON); err != nil || len(repoJSON.Hosts) != 1 {
		t.Fatalf("repo json = %q, %v", stdout, err)
	}

	code, stdout, stderr = invoke(t, env, "", "worker", "start",
		"--repo", "h1/r1", "--title", "Fix login", "--prompt", "Do the thing")
	if code != 0 || !strings.Contains(stdout, "Started worker wrk_1") || !strings.Contains(stdout, "/work/wt_1") {
		t.Fatalf("worker start: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	mu.Lock()
	if startBody["hostId"] != "h1" || startBody["repoId"] != "r1" || startBody["title"] != "Fix login" ||
		startBody["prompt"] != "Do the thing" || authHeader != "Bearer bcl_test" {
		t.Fatalf("start body = %+v auth=%q", startBody, authHeader)
	}
	if _, present := startBody["worktree"]; present {
		t.Fatalf("default start body has worktree: %+v", startBody)
	}
	mu.Unlock()

	// --worktree selects an existing managed worktree (ID or branch:<name>).
	code, _, stderr = invoke(t, env, "", "worker", "start",
		"--repo", "h1/r1", "--title", "Verify login", "--prompt", "Verify it.",
		"--worktree", "branch:icode/existing")
	if code != 0 {
		t.Fatalf("worktree start: %d %s", code, stderr)
	}
	mu.Lock()
	if startBody["worktree"] != "branch:icode/existing" {
		t.Fatalf("worktree start body = %+v", startBody)
	}
	if _, present := startBody["branch"]; present {
		t.Fatalf("worktree start sent branch: %+v", startBody)
	}
	mu.Unlock()

	code, _, stderr = invoke(t, env, "", "worker", "start",
		"--repo", "h1/r1", "--title", "Verify login", "--prompt", "Verify it.",
		"--worktree", "wt_existing", "--branch", "icode/other")
	if code != 2 || !strings.Contains(stderr, "--worktree") {
		t.Fatalf("worktree+branch: code=%d stderr=%q", code, stderr)
	}

	// A missing title is derived from the first prompt line; stdin supplies the brief.
	code, _, stderr = invoke(t, env, "First line\nsecond line", "worker", "start",
		"--repo", "h1/r1", "--prompt", "-")
	if code != 0 {
		t.Fatalf("stdin start: %d %s", code, stderr)
	}
	mu.Lock()
	if startBody["title"] != "First line" || startBody["prompt"] != "First line\nsecond line" {
		t.Fatalf("derived start body = %+v", startBody)
	}
	mu.Unlock()

	// --host + bare repo ID works.
	code, _, stderr = invoke(t, env, "", "worker", "start", "--host", "h1", "--repo", "r1",
		"--prompt", "Bare repo")
	if code != 0 || !strings.Contains(stderr, "") {
		t.Fatalf("host+repo start: %d %s", code, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "worker", "list")
	if code != 0 || !strings.Contains(stdout, "wrk_1") || !strings.Contains(stdout, "completed") {
		t.Fatalf("worker list: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	// Flags after the worker id are accepted.
	code, stdout, stderr = invoke(t, env, "", "worker", "send", "wrk_1", "--prompt", "Follow up")
	if code != 0 || !strings.Contains(stdout, "Sent follow-up") {
		t.Fatalf("worker send: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	mu.Lock()
	if sendBody["prompt"] != "Follow up" {
		t.Fatalf("send body = %+v", sendBody)
	}
	mu.Unlock()

	code, stdout, stderr = invoke(t, env, "", "worker", "read", "wrk_1")
	if code != 0 || !strings.Contains(stdout, "Status: completed") || !strings.Contains(stdout, "All done.") {
		t.Fatalf("worker read: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	code, stdout, _ = invoke(t, env, "", "worker", "show", "wrk_1", "--json")
	if code != 0 || !strings.Contains(stdout, `"id": "wrk_1"`) {
		t.Fatalf("worker show json: code=%d stdout=%q", code, stdout)
	}
	code, stdout, stderr = invoke(t, env, "", "worker", "stop", "wrk_1")
	if code != 0 || !strings.Contains(stdout, "is stopped") {
		t.Fatalf("worker stop: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	code, _, stderr = invoke(t, env, "", "worker", "read", "missing")
	if code != 1 || !strings.Contains(stderr, "not found") || !strings.Contains(stderr, "not_found") {
		t.Fatalf("missing worker: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "worker", "start", "--repo", "bad", "--prompt", "x")
	if code != 2 || !strings.Contains(stderr, "--repo") {
		t.Fatalf("bad repo ref: code=%d stderr=%q", code, stderr)
	}

	promptPath := filepath.Join(t.TempDir(), "brief.md")
	if err := os.WriteFile(promptPath, []byte("From a file."), 0o600); err != nil {
		t.Fatal(err)
	}
	code, _, stderr = invoke(t, env, "", "worker", "start", "--repo", "h1/r1", "--prompt-file", promptPath)
	if code != 0 {
		t.Fatalf("prompt file start: %d %s", code, stderr)
	}
}

func TestCLIWorkerCleanup(t *testing.T) {
	type call struct {
		path string
		body map[string]any
	}
	var (
		mu    sync.Mutex
		calls []call
	)
	workerJSON := func(id, status string) map[string]any {
		return map[string]any{
			"id": id, "botHostId": "h1", "botId": "bot_nova", "botChatId": "ses_home",
			"hostId": "h1", "hostName": "Laptop", "hostOnline": true,
			"repoId": "r1", "repoName": "Project", "worktreeId": "wt_1",
			"worktreePath": "/work/wt_1", "branch": "icode/wt_1",
			"sessionId": "ses_work", "turnId": "trn_1", "title": "Fix login",
			"prompt": "Do the thing", "harness": "claude", "status": status,
			"report": "All done.", "createdAt": "2026-01-01T00:00:00Z",
			"updatedAt": "2026-01-01T00:01:00Z", "cleanedAt": "2026-01-01T00:02:00Z",
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/bot/workers/") &&
			strings.HasSuffix(r.URL.Path, "/cleanup") {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			calls = append(calls, call{path: r.URL.Path, body: body})
			mu.Unlock()
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/bot/workers/"), "/cleanup")
			switch id {
			case "wrk_active":
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
					"code": "invalid_request", "message": "worker is still active",
				}})
			case "wrk_warn":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"worker":   workerJSON(id, "completed"),
					"warnings": []string{"branch icode/wt_1 was not deleted: not fully merged"},
				})
			default:
				_ = json.NewEncoder(w).Encode(map[string]any{"worker": workerJSON(id, "completed")})
			}
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
			"code": "not_found", "message": "not found",
		}})
	}))
	defer server.Close()
	env := testEnv(server.URL)
	lastCall := func() call {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		if len(calls) == 0 {
			t.Fatal("cleanup was not called")
		}
		return calls[len(calls)-1]
	}

	code, stdout, _ := invoke(t, env, "", "help")
	if code != 0 || !strings.Contains(stdout, "worker cleanup") {
		t.Fatalf("top help: code=%d stdout=%q", code, stdout)
	}
	code, stdout, _ = invoke(t, env, "", "worker", "help")
	if code != 0 || !strings.Contains(stdout, "cleanup") {
		t.Fatalf("worker help: code=%d stdout=%q", code, stdout)
	}
	code, stdout, _ = invoke(t, env, "", "worker", "cleanup", "--help")
	if code != 0 || !strings.Contains(stdout, "usage: icodectl worker cleanup <workerId> [--delete-branch] [--json]") {
		t.Fatalf("cleanup help: code=%d stdout=%q", code, stdout)
	}

	code, stdout, stderr := invoke(t, env, "", "worker", "cleanup", "wrk_1")
	if code != 0 || !strings.Contains(stdout, "Cleaned up worker wrk_1 (Fix login).") ||
		strings.Contains(stdout, "deleted") {
		t.Fatalf("cleanup: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	c := lastCall()
	if c.path != "/v1/bot/workers/wrk_1/cleanup" {
		t.Fatalf("cleanup path = %q", c.path)
	}
	if value, ok := c.body["deleteBranch"]; !ok || value != false {
		t.Fatalf("cleanup body = %+v", c.body)
	}

	code, stdout, stderr = invoke(t, env, "", "worker", "cleanup", "wrk_1", "--delete-branch")
	if code != 0 || !strings.Contains(stdout, "Cleaned up worker wrk_1 (Fix login).") ||
		!strings.Contains(stdout, "Branch icode/wt_1 deleted.") {
		t.Fatalf("cleanup delete branch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	c = lastCall()
	if value, ok := c.body["deleteBranch"]; !ok || value != true {
		t.Fatalf("delete branch body = %+v", c.body)
	}

	code, stdout, stderr = invoke(t, env, "", "worker", "cleanup", "wrk_1", "--json")
	if code != 0 {
		t.Fatalf("cleanup json: code=%d stderr=%q", code, stderr)
	}
	var response struct {
		Worker   map[string]any `json:"worker"`
		Warnings []string       `json:"warnings"`
	}
	if err := json.Unmarshal([]byte(stdout), &response); err != nil ||
		response.Worker["id"] != "wrk_1" || response.Worker["cleanedAt"] == nil {
		t.Fatalf("cleanup json = %q, %v", stdout, err)
	}

	code, stdout, stderr = invoke(t, env, "", "worker", "cleanup", "wrk_warn", "--delete-branch")
	if code != 0 || !strings.Contains(stdout, "Cleaned up worker wrk_warn (Fix login).") ||
		!strings.Contains(stdout, "Warning: branch icode/wt_1 was not deleted: not fully merged") ||
		strings.Contains(stdout, "Branch icode/wt_1 deleted.") {
		t.Fatalf("cleanup warning: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "worker", "cleanup", "wrk_active")
	if code != 1 || !strings.Contains(stderr, "worker is still active") ||
		!strings.Contains(stderr, "icodectl worker stop wrk_active") {
		t.Fatalf("cleanup active: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	code, _, stderr = invoke(t, env, "", "worker", "cleanup")
	if code != 2 || !strings.Contains(stderr, "usage: icodectl worker cleanup <workerId>") {
		t.Fatalf("cleanup missing id: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "worker", "cleanup", "wrk_1", "--bogus")
	if code != 2 || !strings.Contains(stderr, `unknown option "--bogus"`) {
		t.Fatalf("cleanup unknown option: code=%d stderr=%q", code, stderr)
	}
}

func TestCLIManagementCommands(t *testing.T) {
	type call struct {
		method string
		path   string
		query  string
		body   map[string]any
	}
	var (
		mu    sync.Mutex
		calls []call
	)
	scoutBot := map[string]any{
		"id": "bot_scout", "name": "Scout 8Q2K", "role": "Researcher",
		"harness": "claude", "providerId": "", "permissionMode": "ask",
		"model":      "claude-sonnet-4-5",
		"manageBots": map[string]any{"enabled": false, "maxSubBots": 5, "maxDepth": 1},
		"createdBy":  map[string]any{"hostId": "h1", "botId": "bot_yancy"},
		"createdAt":  "2026-12-30T10:00:00Z", "updatedAt": "2026-12-30T10:00:00Z",
	}
	yancyBot := map[string]any{
		"id": "bot_yancy", "name": "Yancy", "role": "Coordinator",
		"harness": "claude", "providerId": "", "permissionMode": "accept-edits",
		"model":      "claude-sonnet-4-5",
		"manageBots": map[string]any{"enabled": true, "maxSubBots": 5, "maxDepth": 1},
		"createdAt":  "2026-12-30T09:00:00Z", "updatedAt": "2026-12-30T09:00:00Z",
	}
	groupMember := func(id, botID, name string) map[string]any {
		return map[string]any{
			"id": id, "botHostId": "h1", "botId": botID, "name": name, "role": "Member",
			"hostName": "Laptop", "hostOnline": true, "presence": "idle",
			"joinedAt": "2026-12-30T10:00:00Z",
		}
	}
	groupPayload := func(name string) map[string]any {
		return map[string]any{
			"id": "grp_1", "name": name, "hostId": "h1", "hostName": "Laptop",
			"hostOnline": true, "folder": "group-team", "workspacePath": "/data/group-team",
			"stopped": false, "localMemberCount": 2,
			"members": []map[string]any{
				groupMember("gmem_yancy", "bot_yancy", "Yancy"),
				groupMember("gmem_scout", "bot_scout", "Scout 8Q2K"),
			},
			"posts": []map[string]any{{
				"id": "gpost_1", "seq": 1, "text": "@Scout 8Q2K hello",
				"author":    map[string]any{"kind": "bot", "hostId": "h1", "botId": "bot_yancy", "name": "Yancy"},
				"createdAt": "2026-12-30T10:01:00Z",
				"turns": []map[string]any{{
					"id": "gturn_1", "memberName": "Scout 8Q2K", "status": "completed",
					"replyText": "Scout reply",
				}},
			}},
			"createdAt": "2026-12-30T10:00:00Z", "updatedAt": "2026-12-30T10:01:00Z",
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(&body)
		}
		mu.Lock()
		calls = append(calls, call{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery, body: body})
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.Header.Get("Authorization"), "denied") {
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
				"code": "forbidden", "message": "this bot cannot manage bots",
			}})
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/me":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"hostId": "h1", "botId": "bot_yancy", "canManageBots": true,
				"quotas": map[string]any{
					"maxSubBots": 5, "maxDepth": 1, "subBotCount": 1,
					"hostMaxBots": 20, "hostBotCount": 2,
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/bots":
			_ = json.NewEncoder(w).Encode(map[string]any{"bots": []map[string]any{yancyBot, scoutBot}})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/bots/bot_scout":
			_ = json.NewEncoder(w).Encode(map[string]any{"bot": scoutBot})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/bots":
			created := map[string]any{
				"id": "bot_scout_8q2k", "name": body["name"], "role": body["role"],
				"harness": body["harness"], "providerId": body["providerId"],
				"permissionMode": body["permissionMode"], "model": body["model"],
				"manageBots": map[string]any{"enabled": false, "maxSubBots": 5, "maxDepth": 1},
				"createdBy":  map[string]any{"hostId": "h1", "botId": "bot_yancy"},
				"createdAt":  "2026-12-30T10:00:00Z", "updatedAt": "2026-12-30T10:00:00Z",
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"bot": created})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/groups":
			_ = json.NewEncoder(w).Encode(map[string]any{"groups": []map[string]any{groupPayload("Team 8Q2K")}})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/groups/grp_1":
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/groups":
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/groups/grp_1/members":
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/bot/groups/grp_1/members/gmem_busy":
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
				"code": "conflict", "message": "member has active work; owner approval flow comes in stage 2",
			}})
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/bot/groups/grp_1/members/gmem_scout":
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/groups/grp_1/posts":
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		default:
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
				"code": "not_found", "message": "not found",
			}})
		}
	}))
	defer server.Close()
	env := testEnv(server.URL)
	lastCall := func() call {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		if len(calls) == 0 {
			t.Fatal("no API call recorded")
		}
		return calls[len(calls)-1]
	}

	code, stdout, _ := invoke(t, env, "", "help")
	if code != 0 || !strings.Contains(stdout, "bot create") || !strings.Contains(stdout, "group post") ||
		!strings.Contains(stdout, "me") {
		t.Fatalf("help: code=%d stdout=%q", code, stdout)
	}

	code, stdout, stderr := invoke(t, env, "", "me", "--json")
	if code != 0 || !strings.Contains(stdout, `"canManageBots": true`) {
		t.Fatalf("me json: %d %q %q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, env, "", "me")
	if code != 0 || !strings.Contains(stdout, "Can manage bots: yes") ||
		!strings.Contains(stdout, "sub-bots 1/5") || !strings.Contains(stdout, "maxDepth 1") {
		t.Fatalf("me human: %d %q %q", code, stdout, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "bot", "list", "--host", "h1", "--json")
	if code != 0 || !strings.Contains(stdout, `"id": "bot_scout"`) {
		t.Fatalf("bot list json: %d %q %q", code, stdout, stderr)
	}
	if c := lastCall(); c.path != "/v1/bot/bots" || c.query != "host=h1" {
		t.Fatalf("bot list call = %+v", c)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "list")
	if code != 0 || !strings.Contains(stdout, "bot_yancy") || !strings.Contains(stdout, "Scout 8Q2K") ||
		!strings.Contains(stdout, "on (5 sub-bots, depth 1)") {
		t.Fatalf("bot list human: %d %q %q", code, stdout, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "bot", "show", "h1/bot_scout", "--json")
	if code != 0 || !strings.Contains(stdout, `"createdBy"`) {
		t.Fatalf("bot show json: %d %q %q", code, stdout, stderr)
	}
	if c := lastCall(); c.path != "/v1/bot/bots/bot_scout" || c.query != "host=h1" {
		t.Fatalf("bot show call = %+v", c)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "show", "h1/bot_scout")
	if code != 0 || !strings.Contains(stdout, "Created by: h1/bot_yancy") ||
		!strings.Contains(stdout, "Manage bots: off") {
		t.Fatalf("bot show human: %d %q %q", code, stdout, stderr)
	}
	code, _, stderr = invoke(t, env, "", "bot", "show")
	if code != 2 || !strings.Contains(stderr, "usage: icodectl bot show") {
		t.Fatalf("bot show missing ref: %d %q", code, stderr)
	}

	instructionsPath := filepath.Join(t.TempDir(), "instructions.md")
	if err := os.WriteFile(instructionsPath, []byte("Watch the room.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "create", "--host", "h1", "--name", "Scout 8Q2K",
		"--role", "Researcher", "--instructions-file", instructionsPath,
		"--harness", "claude", "--model", "claude-sonnet-4-5", "--provider", "prov_1",
		"--permission-mode", "ask", "--json")
	if code != 0 || !strings.Contains(stdout, `"id": "bot_scout_8q2k"`) {
		t.Fatalf("bot create json: %d %q %q", code, stdout, stderr)
	}
	createCall := lastCall()
	if createCall.method != http.MethodPost || createCall.path != "/v1/bot/bots" || createCall.query != "host=h1" ||
		createCall.body["name"] != "Scout 8Q2K" || createCall.body["role"] != "Researcher" ||
		createCall.body["instructions"] != "Watch the room." || createCall.body["harness"] != "claude" ||
		createCall.body["model"] != "claude-sonnet-4-5" || createCall.body["providerId"] != "prov_1" ||
		createCall.body["permissionMode"] != "ask" {
		t.Fatalf("bot create call = %+v", createCall)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "create", "--host", "h1", "--name", "Scout")
	if code != 0 || !strings.Contains(stdout, "Created bot bot_scout_8q2k") {
		t.Fatalf("bot create human: %d %q %q", code, stdout, stderr)
	}
	code, _, stderr = invoke(t, env, "", "bot", "create", "--name", "Scout",
		"--instructions", "a", "--instructions-file", instructionsPath)
	if code != 2 || !strings.Contains(stderr, "use either") {
		t.Fatalf("bot create both instructions: %d %q", code, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "group", "list", "--host", "h1", "--json")
	if code != 0 || !strings.Contains(stdout, `"Team 8Q2K"`) {
		t.Fatalf("group list json: %d %q %q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, env, "", "group", "list")
	if code != 0 || !strings.Contains(stdout, "Team 8Q2K") || !strings.Contains(stdout, "Yancy, Scout 8Q2K") {
		t.Fatalf("group list human: %d %q %q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, env, "", "group", "show", "grp_1", "--json")
	if code != 0 || !strings.Contains(stdout, `"author"`) {
		t.Fatalf("group show json: %d %q %q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, env, "", "group", "show", "grp_1")
	if code != 0 || !strings.Contains(stdout, "Yancy (bot)") || !strings.Contains(stdout, "Scout reply") {
		t.Fatalf("group show human: %d %q %q", code, stdout, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "group", "create", "--host", "h1", "--name", "Team 8Q2K",
		"--members", "Yancy,Scout 8Q2K", "--reply-mode", "mentions", "--json")
	if code != 0 || !strings.Contains(stdout, `"name": "Team 8Q2K"`) {
		t.Fatalf("group create json: %d %q %q", code, stdout, stderr)
	}
	groupCreateCall := lastCall()
	if groupCreateCall.path != "/v1/bot/groups" || groupCreateCall.query != "host=h1" ||
		groupCreateCall.body["name"] != "Team 8Q2K" {
		t.Fatalf("group create call = %+v", groupCreateCall)
	}
	ids, ok := groupCreateCall.body["memberBotIds"].([]any)
	if !ok || len(ids) != 2 || ids[0] != "bot_yancy" || ids[1] != "bot_scout" {
		t.Fatalf("group create members = %+v", groupCreateCall.body)
	}
	mode, _ := groupCreateCall.body["replyMode"].(map[string]any)
	if mode["kind"] != "mentions" {
		t.Fatalf("group create replyMode = %+v", groupCreateCall.body["replyMode"])
	}
	code, stdout, stderr = invoke(t, env, "", "group", "create", "--host", "h1", "--name", "Team 8Q2K",
		"--members", "h1/bot_yancy,h1/bot_scout", "--reply-mode", "bot:Yancy")
	if code != 0 || !strings.Contains(stdout, "Created room grp_1 (Team 8Q2K) with 2 member(s).") {
		t.Fatalf("group create refs: %d %q %q", code, stdout, stderr)
	}
	groupCreateCall = lastCall()
	mode, _ = groupCreateCall.body["replyMode"].(map[string]any)
	if mode["kind"] != "bot" || mode["botId"] != "bot_yancy" {
		t.Fatalf("bot reply mode = %+v", groupCreateCall.body["replyMode"])
	}
	code, _, stderr = invoke(t, env, "", "group", "create", "--name", "X", "--reply-mode", "bogus")
	if code != 2 || !strings.Contains(stderr, "unknown --reply-mode") {
		t.Fatalf("bad reply mode: %d %q", code, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "group", "add-member", "grp_1", "h1/bot_scout", "--json")
	if code != 0 || !strings.Contains(stdout, `"id": "grp_1"`) {
		t.Fatalf("add member json: %d %q %q", code, stdout, stderr)
	}
	addCall := lastCall()
	if addCall.path != "/v1/bot/groups/grp_1/members" || addCall.body["hostId"] != "h1" ||
		addCall.body["botId"] != "bot_scout" {
		t.Fatalf("add member call = %+v", addCall)
	}

	code, stdout, stderr = invoke(t, env, "", "group", "remove-member", "grp_1", "gmem_scout", "--json")
	if code != 0 {
		t.Fatalf("remove member: %d %q %q", code, stdout, stderr)
	}
	if c := lastCall(); c.method != http.MethodDelete || c.path != "/v1/bot/groups/grp_1/members/gmem_scout" {
		t.Fatalf("remove member call = %+v", c)
	}
	code, _, stderr = invoke(t, env, "", "group", "remove-member", "grp_1", "gmem_busy")
	if code != 1 || !strings.Contains(stderr, "active work") || !strings.Contains(stderr, "conflict") {
		t.Fatalf("remove active member: %d %q", code, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "group", "post", "grp_1",
		"--text", "please check the room", "--mention", "Scout 8Q2K", "--json")
	if code != 0 || !strings.Contains(stdout, `"id": "grp_1"`) {
		t.Fatalf("group post json: %d %q %q", code, stdout, stderr)
	}
	postCall := lastCall()
	if postCall.path != "/v1/bot/groups/grp_1/posts" ||
		postCall.body["text"] != "@Scout 8Q2K please check the room" {
		t.Fatalf("group post call = %+v", postCall)
	}
	code, stdout, stderr = invoke(t, env, "", "group", "post", "grp_1",
		"--text", "@Scout 8Q2K already mentioned", "--mention", "h1/bot_scout")
	if code != 0 || !strings.Contains(stdout, "Posted to room grp_1") {
		t.Fatalf("group post existing mention: %d %q %q", code, stdout, stderr)
	}
	postCall = lastCall()
	if postCall.body["text"] != "@Scout 8Q2K already mentioned" {
		t.Fatalf("duplicate mention prefix = %+v", postCall.body)
	}
	code, _, stderr = invoke(t, env, "", "group", "post", "grp_1", "--text", "hi", "--mention", "Unknown")
	if code != 1 || !strings.Contains(stderr, "bot not found") {
		t.Fatalf("unknown mention: %d %q", code, stderr)
	}

	deniedEnv := func(key string) string {
		if key == "ICODE_BOT_TOKEN" {
			return "bcl_denied"
		}
		return env(key)
	}
	code, _, stderr = invoke(t, deniedEnv, "", "bot", "list")
	if code != 1 || !strings.Contains(stderr, "forbidden") ||
		!strings.Contains(stderr, "this bot cannot manage bots") {
		t.Fatalf("denied list: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, deniedEnv, "", "me")
	if code != 1 || !strings.Contains(stderr, "forbidden") {
		t.Fatalf("denied me: %d %q", code, stderr)
	}
}
