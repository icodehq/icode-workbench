package botcli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestCLIManagementStage2AEditingAndCollaboration(t *testing.T) {
	type call struct {
		method      string
		path        string
		query       url.Values
		body        map[string]any
		contentType string
		raw         []byte
	}
	var (
		mu          sync.Mutex
		calls       []call
		uploadSeq   int
		uploadedIDs []string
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
			"stopped": false, "replyMode": map[string]any{"kind": "mentions"}, "localMemberCount": 2,
			"members": []map[string]any{
				groupMember("gmem_yancy", "bot_yancy", "Yancy"),
				groupMember("gmem_scout", "bot_scout", "Scout 8Q2K"),
			},
			"posts": []map[string]any{{
				"id": "gpost_1", "seq": 1, "text": "@Scout 8Q2K hello",
				"createdAt": "2026-12-30T10:01:00Z",
				"turns": []map[string]any{{
					"id": "gturn_1", "memberName": "Scout 8Q2K", "status": "completed",
					"replyText": "Scout reply",
				}},
			}},
			"createdAt": "2026-12-30T10:00:00Z", "updatedAt": "2026-12-30T10:01:00Z",
		}
	}
	uploadSeq = 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		recorded := call{
			method: r.Method, path: r.URL.Path, query: r.URL.Query(),
			contentType: r.Header.Get("Content-Type"), raw: raw,
		}
		if strings.Contains(r.Header.Get("Content-Type"), "application/json") && len(raw) > 0 {
			_ = json.Unmarshal(raw, &recorded.body)
		}
		mu.Lock()
		calls = append(calls, recorded)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("host") != "" && r.URL.Query().Get("host") != "h1" {
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
				"code": "forbidden", "message": "permission denied: bot management is limited to the bot's own host",
			}})
			return
		}
		if strings.Contains(r.Header.Get("Authorization"), "denied") {
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
				"code": "forbidden", "message": "permission denied: this bot cannot manage bots",
			}})
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/bots":
			_ = json.NewEncoder(w).Encode(map[string]any{"bots": []map[string]any{yancyBot, scoutBot}})
		case r.Method == http.MethodPatch && r.URL.Path == "/v1/bot/bots/bot_scout":
			updated := map[string]any{}
			for key, value := range scoutBot {
				updated[key] = value
			}
			for _, field := range []string{"name", "role", "model"} {
				if value, ok := recorded.body[field]; ok {
					updated[field] = value
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"bot": updated})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/bots/bot_scout/chats":
			_ = json.NewEncoder(w).Encode(map[string]any{"sessions": []map[string]any{
				{"id": "ses_chat_1", "title": "Scout home", "kind": "chat", "state": "live",
					"updatedAt": "2026-12-30T10:05:00Z"},
				{"id": "ses_chat_2", "title": "Second", "kind": "chat", "state": "exited",
					"updatedAt": "2026-12-30T10:04:00Z"},
			}})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/bots/bot_scout/chats/ses_chat_1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"chatId": "ses_chat_1", "botId": "bot_scout", "title": "Scout home", "limit": 50,
				"messages": []map[string]any{
					{"ordinal": 1, "role": "user", "kind": "prompt", "text": "Inspect repo"},
					{"ordinal": 2, "role": "assistant", "kind": "tool", "tool": "Bash", "status": "completed"},
					{"ordinal": 3, "role": "assistant", "kind": "message", "text": "All done."},
				},
				"hasMore": true,
			})
		case r.Method == http.MethodPatch && r.URL.Path == "/v1/bot/groups/grp_1":
			name := "Team 8Q2K"
			if value, ok := recorded.body["name"].(string); ok {
				name = value
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload(name)})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/groups/grp_1/attachments":
			if r.URL.Query().Get("name") == "reject.png" {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
					"code": "chat_attachment_invalid", "message": "unsupported media type",
				}})
				return
			}
			mu.Lock()
			uploadSeq++
			id := "gatt_" + strings.Repeat("0", 23) + string(rune('0'+uploadSeq))
			uploadedIDs = append(uploadedIDs, id)
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"attachment": map[string]any{
				"attachmentId": id, "name": r.URL.Query().Get("name"),
				"mime": r.Header.Get("Content-Type"), "size": len(raw),
			}})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/groups/grp_1/posts":
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/bot/groups/grp_1/turns/gturn_1/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"group": groupPayload("Team 8Q2K")})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/groups/grp_1/requests/req_1/respond":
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
	callCount := func() int {
		mu.Lock()
		defer mu.Unlock()
		return len(calls)
	}
	lastCall := func() call {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		if len(calls) == 0 {
			t.Fatal("no API call recorded")
		}
		return calls[len(calls)-1]
	}
	callsMatching := func(method, path string) []call {
		mu.Lock()
		defer mu.Unlock()
		var out []call
		for _, entry := range calls {
			if entry.method == method && entry.path == path {
				out = append(out, entry)
			}
		}
		return out
	}

	// Help lists the stage 2A commands.
	code, stdout, _ := invoke(t, env, "", "help")
	if code != 0 {
		t.Fatalf("help exit = %d", code)
	}
	for _, want := range []string{
		"bot update", "bot chats", "bot read", "group update", "group turn", "group respond", "--attach",
	} {
		if !strings.Contains(stdout, want) {
			t.Fatalf("help missing %q: %q", want, stdout)
		}
	}
	code, stdout, _ = invoke(t, env, "", "bot", "help")
	if code != 0 || !strings.Contains(stdout, "update") || !strings.Contains(stdout, "chats") {
		t.Fatalf("bot help: %d %q", code, stdout)
	}
	code, stdout, _ = invoke(t, env, "", "group", "help")
	if code != 0 || !strings.Contains(stdout, "turn") || !strings.Contains(stdout, "respond") {
		t.Fatalf("group help: %d %q", code, stdout)
	}

	// bot update: fields, instructions file, name resolution, validation.
	code, stdout, stderr := invoke(t, env, "", "bot", "update", "h1/bot_scout",
		"--name", "Scout 2", "--role", "Reviewer", "--model", "claude-sonnet-4-5", "--json")
	if code != 0 || !strings.Contains(stdout, `"name": "Scout 2"`) {
		t.Fatalf("bot update json: %d %q %q", code, stdout, stderr)
	}
	updateCall := lastCall()
	if updateCall.method != http.MethodPatch || updateCall.path != "/v1/bot/bots/bot_scout" ||
		updateCall.query.Get("host") != "h1" || updateCall.body["name"] != "Scout 2" ||
		updateCall.body["role"] != "Reviewer" || updateCall.body["model"] != "claude-sonnet-4-5" {
		t.Fatalf("bot update call = %+v", updateCall)
	}
	if _, present := updateCall.body["permissionMode"]; present {
		t.Fatalf("bot update sent forbidden field: %+v", updateCall.body)
	}
	instructionsPath := filepath.Join(t.TempDir(), "instructions.md")
	if err := os.WriteFile(instructionsPath, []byte("Review every post.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "update", "--host", "h1", "Scout 8Q2K",
		"--instructions-file", instructionsPath)
	if code != 0 || !strings.Contains(stdout, "Bot bot_scout — Scout 8Q2K") {
		t.Fatalf("bot update instruct file: %d %q %q", code, stdout, stderr)
	}
	updateCall = lastCall()
	if updateCall.path != "/v1/bot/bots/bot_scout" || updateCall.body["instructions"] != "Review every post." {
		t.Fatalf("bot update instructions call = %+v", updateCall)
	}
	if _, present := updateCall.body["name"]; present {
		t.Fatalf("bot update sent unset name: %+v", updateCall.body)
	}
	before := callCount()
	code, _, stderr = invoke(t, env, "", "bot", "update", "h1/bot_scout")
	if code != 2 || !strings.Contains(stderr, "at least one of") {
		t.Fatalf("bot update empty: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "bot", "update", "h1/bot_scout",
		"--instructions", "a", "--instructions-file", instructionsPath)
	if code != 2 || !strings.Contains(stderr, "use either") {
		t.Fatalf("bot update both instructions: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "bot", "update", "h1/bot_scout", "--bogus", "x")
	if code != 2 || !strings.Contains(stderr, `unknown option "--bogus"`) {
		t.Fatalf("bot update unknown option: %d %q", code, stderr)
	}
	for _, args := range [][]string{
		{"--permission-mode", "ask"},
		{"--harness", "codex"},
		{"--provider", "prov_x"},
		{"--workspace", "/tmp/x"},
		{"--coordinator-approvals", "on"},
	} {
		all := append([]string{"bot", "update", "h1/bot_scout"}, args...)
		code, _, stderr = invoke(t, env, "", all...)
		if code != 2 || !strings.Contains(stderr, "one-way door") ||
			!strings.Contains(stderr, "stage 2A") || !strings.Contains(stderr, "2B") {
			t.Fatalf("bot update %v: %d %q", args, code, stderr)
		}
	}
	code, _, stderr = invoke(t, env, "", "bot", "update", "h1/bot_scout", "--manage-bots", "on")
	if code != 2 || !strings.Contains(stderr, "only the owner") {
		t.Fatalf("bot update manage-bots flag: %d %q", code, stderr)
	}
	if callCount() != before {
		t.Fatal("invalid bot update made an API call")
	}
	code, _, stderr = invoke(t, env, "", "bot", "update", "h2/bot_scout", "--name", "Cross")
	if code != 1 || !strings.Contains(stderr, "limited to the bot's own host") {
		t.Fatalf("bot update cross-host: %d %q", code, stderr)
	}

	// bot chats and bot read.
	code, stdout, stderr = invoke(t, env, "", "bot", "chats", "h1/bot_scout", "--json")
	if code != 0 || !strings.Contains(stdout, `"ses_chat_1"`) {
		t.Fatalf("bot chats json: %d %q %q", code, stdout, stderr)
	}
	chatsCall := lastCall()
	if chatsCall.path != "/v1/bot/bots/bot_scout/chats" || chatsCall.query.Get("host") != "h1" {
		t.Fatalf("bot chats call = %+v", chatsCall)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "chats", "h1/bot_scout")
	if code != 0 || !strings.Contains(stdout, "Scout home") || !strings.Contains(stdout, "ses_chat_2") {
		t.Fatalf("bot chats human: %d %q %q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "read", "h1/bot_scout",
		"--chat", "ses_chat_1", "--limit", "2", "--json")
	if code != 0 || !strings.Contains(stdout, `"All done."`) || !strings.Contains(stdout, `"limit": 50`) {
		t.Fatalf("bot read json: %d %q %q", code, stdout, stderr)
	}
	readCall := lastCall()
	if readCall.path != "/v1/bot/bots/bot_scout/chats/ses_chat_1" ||
		readCall.query.Get("host") != "h1" || readCall.query.Get("limit") != "2" {
		t.Fatalf("bot read call = %+v", readCall)
	}
	code, stdout, stderr = invoke(t, env, "", "bot", "read", "h1/bot_scout", "--chat", "ses_chat_1")
	if code != 0 || !strings.Contains(stdout, "[1] user: Inspect repo") ||
		!strings.Contains(stdout, "[2] assistant tool: Bash (completed)") ||
		!strings.Contains(stdout, "[3] assistant: All done.") {
		t.Fatalf("bot read human: %d %q %q", code, stdout, stderr)
	}
	before = callCount()
	code, _, stderr = invoke(t, env, "", "bot", "read", "h1/bot_scout")
	if code != 2 || !strings.Contains(stderr, "--chat is required") {
		t.Fatalf("bot read missing chat: %d %q", code, stderr)
	}
	for _, bad := range []string{"0", "-2", "abc"} {
		code, _, stderr = invoke(t, env, "", "bot", "read", "h1/bot_scout", "--chat", "ses_chat_1", "--limit", bad)
		if code != 2 || !strings.Contains(stderr, "positive integer") {
			t.Fatalf("bot read limit %q: %d %q", bad, code, stderr)
		}
	}
	code, _, stderr = invoke(t, env, "", "bot", "read", "h1/bot_scout", "--chat", "ses_chat_1", "--limit", "500")
	if code != 2 || !strings.Contains(stderr, "between 1 and 200") {
		t.Fatalf("bot read large limit: %d %q", code, stderr)
	}
	if callCount() != before {
		t.Fatal("invalid bot read made an API call")
	}

	// group update.
	code, stdout, stderr = invoke(t, env, "", "group", "update", "grp_1", "--name", "Edit 8Q2K")
	if code != 0 || !strings.Contains(stdout, "Room grp_1 — Edit 8Q2K") ||
		!strings.Contains(stdout, "Replies: mentions") || !strings.Contains(stdout, "[turn gturn_1]") {
		t.Fatalf("group update human: %d %q %q", code, stdout, stderr)
	}
	updateCall = lastCall()
	if updateCall.method != http.MethodPatch || updateCall.path != "/v1/bot/groups/grp_1" ||
		updateCall.body["name"] != "Edit 8Q2K" {
		t.Fatalf("group update call = %+v", updateCall)
	}
	code, stdout, stderr = invoke(t, env, "", "group", "update", "grp_1", "--reply-mode", "all", "--json")
	if code != 0 || !strings.Contains(stdout, `"name": "Team 8Q2K"`) {
		t.Fatalf("group update json: %d %q %q", code, stdout, stderr)
	}
	updateCall = lastCall()
	mode, _ := updateCall.body["replyMode"].(map[string]any)
	if mode["kind"] != "all" {
		t.Fatalf("group update replyMode = %+v", updateCall.body)
	}
	code, _, stderr = invoke(t, env, "", "group", "update", "grp_1", "--reply-mode", "bot:Yancy",
		"--name", "Both 8Q2K")
	if code != 0 {
		t.Fatalf("group update bot mode: %d %q", code, stderr)
	}
	updateCall = lastCall()
	mode, _ = updateCall.body["replyMode"].(map[string]any)
	if updateCall.body["name"] != "Both 8Q2K" || mode["kind"] != "bot" || mode["botId"] != "bot_yancy" {
		t.Fatalf("group update bot mode body = %+v", updateCall.body)
	}
	before = callCount()
	code, _, stderr = invoke(t, env, "", "group", "update", "grp_1")
	if code != 2 || !strings.Contains(stderr, "--name or --reply-mode is required") {
		t.Fatalf("group update empty: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "group", "update", "grp_1", "--reply-mode", "bogus")
	if code != 2 || !strings.Contains(stderr, "unknown --reply-mode") {
		t.Fatalf("group update bad mode: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "group", "update", "grp_1", "--host", "h1", "--name", "X")
	if code != 2 || !strings.Contains(stderr, `unknown option "--host"`) {
		t.Fatalf("group update unknown flag: %d %q", code, stderr)
	}
	if callCount() != before {
		t.Fatal("invalid group update made an API call")
	}

	// group post --attach: upload + post, multiple attachments, attachment-only.
	dir := t.TempDir()
	pngPath := filepath.Join(dir, "diagram.png")
	pngData := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02}
	if err := os.WriteFile(pngPath, pngData, 0o600); err != nil {
		t.Fatal(err)
	}
	jpgPath := filepath.Join(dir, "photo.jpg")
	if err := os.WriteFile(jpgPath, []byte{0xff, 0xd8, 0xff, 0xe0}, 0o600); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr = invoke(t, env, "", "group", "post", "grp_1",
		"--text", "see the image", "--attach", pngPath, "--attach", jpgPath)
	if code != 0 || !strings.Contains(stdout, "Posted to room grp_1") {
		t.Fatalf("group post attach: %d %q %q", code, stdout, stderr)
	}
	uploads := callsMatching(http.MethodPost, "/v1/bot/groups/grp_1/attachments")
	if len(uploads) != 2 {
		t.Fatalf("attachment uploads = %+v", uploads)
	}
	if uploads[0].query.Get("name") != "diagram.png" || uploads[0].contentType != "image/png" ||
		string(uploads[0].raw) != string(pngData) {
		t.Fatalf("first upload = %+v", uploads[0])
	}
	if uploads[1].query.Get("name") != "photo.jpg" || uploads[1].contentType != "image/jpeg" {
		t.Fatalf("second upload = %+v", uploads[1])
	}
	postCall := lastCall()
	if postCall.path != "/v1/bot/groups/grp_1/posts" || postCall.body["text"] != "see the image" {
		t.Fatalf("post call = %+v", postCall)
	}
	ids, _ := postCall.body["attachments"].([]any)
	mu.Lock()
	firstTwo := append([]string(nil), uploadedIDs[:2]...)
	mu.Unlock()
	if len(ids) != 2 || len(firstTwo) != 2 || ids[0] != firstTwo[0] || ids[1] != firstTwo[1] {
		t.Fatalf("post attachment ids = %+v want %+v", ids, firstTwo)
	}
	// Attachment-only post (no --text) is allowed by the user post rule.
	code, stdout, stderr = invoke(t, env, "", "group", "post", "grp_1", "--attach", pngPath)
	if code != 0 || !strings.Contains(stdout, "Posted to room grp_1") {
		t.Fatalf("attachment-only post: %d %q %q", code, stdout, stderr)
	}
	postCall = lastCall()
	ids, _ = postCall.body["attachments"].([]any)
	if len(ids) != 1 || postCall.body["text"] != "" {
		t.Fatalf("attachment-only post body = %+v", postCall.body)
	}
	// A missing or unsupported file fails before any post is created.
	postsBefore := len(callsMatching(http.MethodPost, "/v1/bot/groups/grp_1/posts"))
	code, _, stderr = invoke(t, env, "", "group", "post", "grp_1", "--text", "x", "--attach", filepath.Join(dir, "missing.png"))
	if code != 1 || !strings.Contains(stderr, "read attachment") {
		t.Fatalf("missing attachment: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "group", "post", "grp_1", "--text", "x", "--attach", instructionsPath)
	if code != 1 || !strings.Contains(stderr, "unsupported image type") {
		t.Fatalf("unsupported attachment: %d %q", code, stderr)
	}
	rejectPath := filepath.Join(dir, "reject.png")
	if err := os.WriteFile(rejectPath, pngData, 0o600); err != nil {
		t.Fatal(err)
	}
	code, _, stderr = invoke(t, env, "", "group", "post", "grp_1", "--text", "x", "--attach", rejectPath)
	if code != 1 || !strings.Contains(stderr, "unsupported media type") {
		t.Fatalf("rejected upload: %d %q", code, stderr)
	}
	if got := len(callsMatching(http.MethodPost, "/v1/bot/groups/grp_1/posts")); got != postsBefore {
		t.Fatalf("failed attachment post created %d extra posts", got-postsBefore)
	}

	// group turn retry/steer/send-now, with --text rejected before any API call.
	for _, op := range []string{"retry", "steer", "send-now"} {
		code, stdout, stderr = invoke(t, env, "", "group", "turn", op, "grp_1", "gturn_1")
		if code != 0 || !strings.Contains(stdout, "Room grp_1 — Team 8Q2K") {
			t.Fatalf("group turn %s: %d %q %q", op, code, stdout, stderr)
		}
		turnCall := lastCall()
		if turnCall.method != http.MethodPost || turnCall.path != "/v1/bot/groups/grp_1/turns/gturn_1/"+op ||
			len(turnCall.raw) != 0 {
			t.Fatalf("group turn %s call = %+v", op, turnCall)
		}
	}
	for _, args := range [][]string{
		{"--text", "extra"},
		{"--text=extra"},
	} {
		before = callCount()
		all := append([]string{"group", "turn", "retry", "grp_1", "gturn_1"}, args...)
		code, _, stderr = invoke(t, env, "", all...)
		if code != 2 || !strings.Contains(stderr, "not supported") ||
			!strings.Contains(stderr, "stage 2A") || !strings.Contains(stderr, "2B") {
			t.Fatalf("group turn --text %v: %d %q", args, code, stderr)
		}
		if callCount() != before {
			t.Fatalf("group turn --text %v made an API call", args)
		}
	}
	before = callCount()
	code, _, stderr = invoke(t, env, "", "group", "turn", "bogus", "grp_1", "gturn_1")
	if code != 2 || !strings.Contains(stderr, "unknown group turn command") {
		t.Fatalf("group turn unknown op: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "group", "turn", "retry", "grp_1")
	if code != 2 || !strings.Contains(stderr, "usage: icodectl group turn retry") {
		t.Fatalf("group turn missing turn: %d %q", code, stderr)
	}
	if callCount() != before {
		t.Fatal("invalid group turn made an API call")
	}

	// group respond --answer only.
	code, stdout, stderr = invoke(t, env, "", "group", "respond", "grp_1",
		"--request", "req_1", "--answer", "v1.2.3")
	if code != 0 || !strings.Contains(stdout, "Room grp_1 — Team 8Q2K") {
		t.Fatalf("group respond: %d %q %q", code, stdout, stderr)
	}
	respondCall := lastCall()
	if respondCall.method != http.MethodPost || respondCall.path != "/v1/bot/groups/grp_1/requests/req_1/respond" ||
		respondCall.body["answer"] != "v1.2.3" {
		t.Fatalf("group respond call = %+v", respondCall)
	}
	if _, present := respondCall.body["decision"]; present {
		t.Fatalf("group respond sent decision: %+v", respondCall.body)
	}
	before = callCount()
	code, _, stderr = invoke(t, env, "", "group", "respond", "grp_1", "--request", "req_1")
	if code != 2 || !strings.Contains(stderr, "--answer is required") {
		t.Fatalf("group respond missing answer: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "group", "respond", "grp_1", "--answer", "v1")
	if code != 2 || !strings.Contains(stderr, "--request is required") {
		t.Fatalf("group respond missing request: %d %q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "group", "respond", "grp_1",
		"--request", "req_1", "--answer", "v1", "--decision", "allow")
	if code != 2 || !strings.Contains(stderr, "approve/deny") ||
		!strings.Contains(stderr, "not supported in stage 2A") {
		t.Fatalf("group respond decision flag: %d %q", code, stderr)
	}
	if callCount() != before {
		t.Fatal("invalid group respond made an API call")
	}

	// Gate 403 maps cleanly for every new command family.
	deniedEnv := func(key string) string {
		if key == "ICODE_BOT_TOKEN" {
			return "bcl_denied"
		}
		return env(key)
	}
	for _, args := range [][]string{
		{"bot", "update", "h1/bot_scout", "--name", "X"},
		{"bot", "chats", "h1/bot_scout"},
		{"bot", "read", "h1/bot_scout", "--chat", "ses_chat_1"},
		{"group", "update", "grp_1", "--name", "X"},
		{"group", "post", "grp_1", "--text", "x"},
		{"group", "turn", "retry", "grp_1", "gturn_1"},
		{"group", "respond", "grp_1", "--request", "req_1", "--answer", "x"},
	} {
		code, _, stderr = invoke(t, deniedEnv, "", args...)
		if code != 1 || !strings.Contains(stderr, "forbidden") ||
			!strings.Contains(stderr, "this bot cannot manage bots") {
			t.Fatalf("denied %v: %d %q", args, code, stderr)
		}
	}
}
