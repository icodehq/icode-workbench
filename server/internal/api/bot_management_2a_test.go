package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func botCLIRaw(
	t *testing.T, server *httptest.Server, token, method, path, contentType string, body []byte,
) (int, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, server.URL+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

func auditDetailMap(t *testing.T, entry testAuditEntry) map[string]any {
	t.Helper()
	var detail map[string]any
	if err := json.Unmarshal(entry.Detail, &detail); err != nil {
		t.Fatalf("decode audit detail: %v (%s)", err, entry.Detail)
	}
	return detail
}

func auditDetailStrings(t *testing.T, value any) []string {
	t.Helper()
	raw, ok := value.([]any)
	if !ok {
		t.Fatalf("expected string list, got %T (%v)", value, value)
	}
	out := make([]string, 0, len(raw))
	for _, entry := range raw {
		text, ok := entry.(string)
		if !ok {
			t.Fatalf("expected string entry, got %T", entry)
		}
		out = append(out, text)
	}
	return out
}

func countAuditActions(entries []testAuditEntry, action string) int {
	count := 0
	for _, entry := range entries {
		if entry.Action == action {
			count++
		}
	}
	return count
}

func hostBotSnapshot(t *testing.T, host *fakeGroupHost, botID string) protocol.BotSnapshot {
	t.Helper()
	host.mu.Lock()
	defer host.mu.Unlock()
	bot, ok := host.bots[botID]
	if !ok {
		t.Fatalf("missing host bot %s", botID)
	}
	return bot
}

func assertNoSecretFields(t *testing.T, label string, body []byte, extra ...string) {
	t.Helper()
	lower := strings.ToLower(string(body))
	words := append([]string{
		"token", "apikey", "api_key", "secret", "password", "authorization",
		"credential", "instructions", "providerkey", "systemprompt",
	}, extra...)
	for _, word := range words {
		if strings.Contains(lower, strings.ToLower(word)) {
			t.Fatalf("%s leaked %q: %s", label, word, body)
		}
	}
}

func TestBotManagementStage2AGroupUpdate(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	otherRoom := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_other"})
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Edit Room", "memberBotIds": []string{"bot_yancy", "bot_scout"},
	})
	if status != http.StatusOK {
		t.Fatalf("create room: %d %s", status, body)
	}
	room := decodeGroup(t, body)

	// Rename only.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID, map[string]any{"name": "Edit 8Q2K"})
	if status != http.StatusOK {
		t.Fatalf("bot group rename: %d %s", status, body)
	}
	renamed := decodeGroup(t, body)
	if renamed.Name != "Edit 8Q2K" || renamed.Revision <= room.Revision {
		t.Fatalf("renamed room = %+v (was %+v)", renamed, room)
	}
	entries := fetchAudit(t, env, host.hostID, "bot_yancy")
	if len(entries) == 0 || entries[0].Action != "group.update" || entries[0].TargetGroupID != room.ID ||
		entries[0].TargetHostID != host.hostID || entries[0].ActorHostID != host.hostID ||
		entries[0].ActorBotID != "bot_yancy" || entries[0].ActorChatID != "ses_chat_bot_yancy" {
		t.Fatalf("rename audit = %+v", entries)
	}
	detail := auditDetailMap(t, entries[0])
	if detail["name"] != "Edit 8Q2K" {
		t.Fatalf("rename audit detail = %+v", detail)
	}
	if fields := auditDetailStrings(t, detail["fields"]); len(fields) != 1 || fields[0] != "name" {
		t.Fatalf("rename audit fields = %+v", detail["fields"])
	}

	// Reply mode only, covering all three kinds.
	modes := []struct {
		body  map[string]any
		kind  string
		botID string
	}{
		{map[string]any{"replyMode": map[string]any{"kind": "all"}}, "all", ""},
		{map[string]any{"replyMode": map[string]any{"kind": "bot", "botId": "bot_scout"}}, "bot", "bot_scout"},
		{map[string]any{"replyMode": map[string]any{"kind": "mentions"}}, "mentions", ""},
	}
	for _, mode := range modes {
		status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
			"/v1/bot/groups/"+room.ID, mode.body)
		if status != http.StatusOK {
			t.Fatalf("reply mode %s: %d %s", mode.kind, status, body)
		}
		updated := decodeGroup(t, body)
		if updated.ReplyMode.Kind != mode.kind || updated.ReplyMode.BotID != mode.botID {
			t.Fatalf("reply mode %s = %+v", mode.kind, updated.ReplyMode)
		}
		newest := fetchAudit(t, env, host.hostID, "bot_yancy")[0]
		if newest.Action != "group.update" {
			t.Fatalf("reply mode audit = %+v", newest)
		}
		modeDetail := auditDetailMap(t, newest)
		if fields := auditDetailStrings(t, modeDetail["fields"]); len(fields) != 1 || fields[0] != "replyMode" {
			t.Fatalf("reply mode audit fields = %+v", modeDetail)
		}
		reply, _ := modeDetail["replyMode"].(map[string]any)
		if reply["kind"] != mode.kind {
			t.Fatalf("reply mode audit detail = %+v", modeDetail)
		}
	}

	// Both fields in one request.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID, map[string]any{
			"name": "Both 8Q2K", "replyMode": map[string]any{"kind": "bot", "botId": "bot_yancy"},
		})
	if status != http.StatusOK {
		t.Fatalf("bot group update both: %d %s", status, body)
	}
	both := decodeGroup(t, body)
	if both.Name != "Both 8Q2K" || both.ReplyMode.Kind != "bot" || both.ReplyMode.BotID != "bot_yancy" {
		t.Fatalf("both update = %+v", both)
	}
	bothDetail := auditDetailMap(t, fetchAudit(t, env, host.hostID, "bot_yancy")[0])
	if fields := auditDetailStrings(t, bothDetail["fields"]); len(fields) != 2 ||
		fields[0] != "name" || fields[1] != "replyMode" {
		t.Fatalf("both audit fields = %+v", bothDetail["fields"])
	}

	// Revision conflict matches the user PATCH error; the room is unchanged.
	current := env.getGroup(t, room.ID)
	stale := current.Revision - 1
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID, map[string]any{"name": "Conflict", "expectedRevision": stale})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupConflict) ||
		!strings.Contains(string(body), "changed since it was loaded") {
		t.Fatalf("bot stale revision = %d %s", status, body)
	}
	userStatus, userBody := groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+room.ID,
		map[string]any{"name": "Conflict", "expectedRevision": stale})
	if userStatus != status || !strings.Contains(string(userBody), protocol.ErrGroupConflict) {
		t.Fatalf("user stale revision = %d %s", userStatus, userBody)
	}
	if env.getGroup(t, room.ID).Name != "Both 8Q2K" {
		t.Fatal("stale update changed the room")
	}
	// Successful expectedRevision works for both paths (user path unchanged).
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID, map[string]any{"name": "Revision 8Q2K", "expectedRevision": current.Revision})
	if status != http.StatusOK {
		t.Fatalf("matching revision: %d %s", status, body)
	}
	updatedRevision := decodeGroup(t, body).Revision
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+room.ID,
		map[string]any{"name": "User Edited", "expectedRevision": updatedRevision})
	if status != http.StatusOK || decodeGroup(t, body).Name != "User Edited" {
		t.Fatalf("user rename: %d %s", status, body)
	}

	// Validation errors are shared with the user path.
	invalid := []struct {
		name string
		body map[string]any
		want string
	}{
		{"empty", map[string]any{}, "name or replyMode is required"},
		{"empty name", map[string]any{"name": "  "}, "name must be"},
		{"unknown kind", map[string]any{"replyMode": map[string]any{"kind": "bogus"}}, "replyMode.kind"},
		{"missing bot", map[string]any{"replyMode": map[string]any{"kind": "bot", "botId": "bot_missing"}}, "must be a current member"},
		{"empty bot", map[string]any{"replyMode": map[string]any{"kind": "bot"}}, "replyMode.botId is required"},
	}
	for _, tc := range invalid {
		status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
			"/v1/bot/groups/"+room.ID, tc.body)
		if status != http.StatusBadRequest || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s update = %d %s", tc.name, status, body)
		}
	}

	// Cross-host room and host query are rejected.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+otherRoom.ID, map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host update = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID+"?host="+otherHost.hostID, map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host query update = %d %s", status, body)
	}

	// Gate off (regular bot and supervisor with capability disabled) returns 403.
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID, map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular update = %d %s", status, body)
	}
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/groups/"+room.ID, map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("disabled supervisor update = %d %s", status, body)
	}
}

func TestBotManagementStage2ABotUpdate(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	configureBot(host, "bot_yancy", func(bot *protocol.BotSnapshot) {
		bot.Model = "claude-sonnet-4-5"
		bot.PermissionMode = "auto"
	})
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	// Every one-way-door, capability, and unknown field is rejected without
	// touching the host bot or writing audit.
	forbidden := []struct {
		key   string
		value any
		want  string
	}{
		{"permissionMode", "ask", "one-way door"},
		{"harness", "claude", "one-way door"},
		{"providerId", "prov_1", "one-way door"},
		{"workspacePath", "/tmp/elsewhere", "one-way door"},
		{"coordinatorApprovals", true, "one-way door"},
		{"confirmHarnessSwitch", true, "one-way door"},
		{"manageBots", map[string]any{"enabled": true}, "only the owner"},
		{"createdBy", map[string]any{"hostId": host.hostID, "botId": "bot_yancy"}, "not supported"},
		{"id", "bot_custom", "not supported"},
		{"avatarShape", "orb", "not supported"},
		{"unknownField", "x", "not supported"},
	}
	before := hostBotSnapshot(t, host, "bot_scout")
	for _, tc := range forbidden {
		status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
			"/v1/bot/bots/bot_scout", map[string]any{tc.key: tc.value})
		if status != http.StatusBadRequest || !strings.Contains(string(body), tc.want) ||
			!strings.Contains(string(body), protocol.ErrInvalidRequest) {
			t.Fatalf("forbidden %s = %d %s", tc.key, status, body)
		}
	}
	after := hostBotSnapshot(t, host, "bot_scout")
	if after.Name != before.Name || after.Role != before.Role || after.Harness != before.Harness ||
		after.ProviderID != before.ProviderID || after.PermissionMode != before.PermissionMode ||
		after.Model != before.Model || after.Instructions != before.Instructions ||
		after.CoordinatorApprovals != before.CoordinatorApprovals {
		t.Fatalf("rejected updates changed bot: %+v -> %+v", before, after)
	}
	if entries := fetchAudit(t, env, host.hostID, "bot_yancy"); len(entries) != 0 {
		t.Fatalf("rejected updates wrote audit: %+v", entries)
	}
	// A mixed body is rejected as a whole.
	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"name": "Sneaky", "permissionMode": "ask"})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "one-way door") {
		t.Fatalf("mixed update = %d %s", status, body)
	}
	if hostBotSnapshot(t, host, "bot_scout").Name == "Sneaky" {
		t.Fatal("mixed rejected update renamed the bot")
	}

	// Empty and malformed bodies.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "at least one of") {
		t.Fatalf("empty update = %d %s", status, body)
	}
	for _, raw := range []string{`{"name": null}`, `{"name": 5}`, `{"model": true}`, `not json`} {
		status, body = botCLIRaw(t, env.server, supervisorToken, http.MethodPatch,
			"/v1/bot/bots/bot_scout", "application/json", []byte(raw))
		if status != http.StatusBadRequest {
			t.Fatalf("malformed %s = %d %s", raw, status, body)
		}
	}

	// Model ceiling: only the supervisor's own model is accepted.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"model": "claude-opus-4-6"})
	if status != http.StatusBadRequest ||
		!strings.Contains(string(body), "model cannot exceed the operator's model; stage 2A only allows your own model") {
		t.Fatalf("other model = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"model": ""})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "model cannot exceed") {
		t.Fatalf("empty model under non-empty operator = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"model": "claude-sonnet-4-5"})
	if status != http.StatusOK || decodeTestPublicBot(t, body).Model != "claude-sonnet-4-5" {
		t.Fatalf("same model = %d %s", status, body)
	}
	if hostBotSnapshot(t, host, "bot_scout").Model != "claude-sonnet-4-5" {
		t.Fatal("model not persisted to host")
	}

	// Each allowed field alone, then a combination.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"name": "Scout Renamed"})
	if status != http.StatusOK {
		t.Fatalf("update name: %d %s", status, body)
	}
	if decodeTestPublicBot(t, body).Name != "Scout Renamed" || strings.Contains(string(body), "instructions") {
		t.Fatalf("update name response = %s", body)
	}
	assertNoSecretFields(t, "bot update", body)
	detail := auditDetailMap(t, fetchAudit(t, env, host.hostID, "bot_yancy")[0])
	if detail["name"] != "Scout Renamed" || len(auditDetailStrings(t, detail["fields"])) != 1 ||
		auditDetailStrings(t, detail["fields"])[0] != "name" {
		t.Fatalf("name audit detail = %+v", detail)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"role": "Reviewer"})
	if status != http.StatusOK || decodeTestPublicBot(t, body).Role != "Reviewer" {
		t.Fatalf("update role: %d %s", status, body)
	}
	instructionText := "Review every room post twice."
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"instructions": instructionText})
	if status != http.StatusOK || strings.Contains(string(body), "Review every") ||
		strings.Contains(string(body), "instructions") {
		t.Fatalf("update instructions: %d %s", status, body)
	}
	if got := hostBotSnapshot(t, host, "bot_scout").Instructions; got != instructionText {
		t.Fatalf("instructions on host = %q", got)
	}
	instructionEntry := fetchAudit(t, env, host.hostID, "bot_yancy")[0]
	instructionDetail := auditDetailMap(t, instructionEntry)
	if instructionDetail["instructionsLength"] != float64(len([]rune(instructionText))) {
		t.Fatalf("instructions audit length = %+v", instructionDetail)
	}
	if strings.Contains(string(instructionEntry.Detail), "Review every") {
		t.Fatalf("instructions audit leaked text: %s", instructionEntry.Detail)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{
			"name": "Scout 8Q2K", "role": "Researcher",
			"instructions": "Back to research.", "model": "claude-sonnet-4-5",
		})
	if status != http.StatusOK {
		t.Fatalf("combined update: %d %s", status, body)
	}
	combined := decodeTestPublicBot(t, body)
	if combined.Name != "Scout 8Q2K" || combined.Role != "Researcher" || combined.Model != "claude-sonnet-4-5" {
		t.Fatalf("combined bot = %+v", combined)
	}
	combinedDetail := auditDetailMap(t, fetchAudit(t, env, host.hostID, "bot_yancy")[0])
	combinedFields := auditDetailStrings(t, combinedDetail["fields"])
	if len(combinedFields) != 4 || combinedFields[0] != "name" || combinedFields[1] != "role" ||
		combinedFields[2] != "instructions" || combinedFields[3] != "model" {
		t.Fatalf("combined audit fields = %+v", combinedFields)
	}
	entries := fetchAudit(t, env, host.hostID, "bot_scout")
	updated := 0
	for _, entry := range entries {
		if entry.Action == "bot.update" && entry.TargetBotID == "bot_scout" && entry.ActorBotID == "bot_yancy" {
			updated++
		}
	}
	if updated != 5 {
		t.Fatalf("bot.update audit count = %d entries=%+v", updated, entries)
	}

	// Host validation is passed through (empty name).
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"name": "   "})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "name must be") {
		t.Fatalf("empty name = %d %s", status, body)
	}

	// Empty operator model: only an empty model is accepted.
	configureBot(host, "bot_yancy", func(bot *protocol.BotSnapshot) { bot.Model = "" })
	configureBot(host, "bot_scout", func(bot *protocol.BotSnapshot) { bot.Model = "" })
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"model": "claude-sonnet-4-5"})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "model cannot exceed") {
		t.Fatalf("model under empty operator = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"model": ""})
	if status != http.StatusOK || decodeTestPublicBot(t, body).Model != "" {
		t.Fatalf("empty model under empty operator = %d %s", status, body)
	}

	// Own host only, unknown bot, and gate.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout?host="+otherHost.hostID, map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host update = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_missing", map[string]any{"name": "Nope"})
	if status != http.StatusNotFound || !strings.Contains(string(body), protocol.ErrBotNotFound) {
		t.Fatalf("missing bot update = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular update = %d %s", status, body)
	}
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPatch,
		"/v1/bot/bots/bot_scout", map[string]any{"name": "Nope"})
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("disabled supervisor update = %d %s", status, body)
	}

	// User bot update path still works unchanged (owner can edit anything).
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/hosts/"+host.hostID+"/bots/bot_nova",
		map[string]any{"name": "Nova Renamed", "permissionMode": "auto"})
	if status != http.StatusOK || !strings.Contains(string(body), "Nova Renamed") {
		t.Fatalf("user bot update = %d %s", status, body)
	}
}

func TestBotManagementStage2AGroupPostAttachments(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	otherRoom := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_other"})
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Attach 8Q2K", "memberBotIds": []string{"bot_yancy", "bot_scout"},
	})
	if status != http.StatusOK {
		t.Fatalf("create room: %d %s", status, body)
	}
	room := decodeGroup(t, body)
	upload := func(name, mime string, data []byte) (int, []byte) {
		return botCLIRaw(t, env.server, supervisorToken, http.MethodPost,
			"/v1/bot/groups/"+room.ID+"/attachments?name="+url.QueryEscape(name), mime, data)
	}

	status, body = upload("diagram.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("bot upload: %d %s", status, body)
	}
	first := decodeGroupAttachmentUpload(t, body)
	if !groupAttachmentIDPattern.MatchString(first.AttachmentID) || first.Name != "diagram.png" ||
		first.Mime != "image/png" || first.Size != int64(len(fakePNGBytes)) ||
		!strings.HasPrefix(first.Path, ".icode/attachments/") {
		t.Fatalf("first upload = %+v", first)
	}
	status, body = upload("second.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("bot upload 2: %d %s", status, body)
	}
	second := decodeGroupAttachmentUpload(t, body)

	// Validation mirrors the user attachment endpoint.
	status, body = upload("notes.txt", "text/plain", []byte("hello"))
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrChatAttachmentInvalid) {
		t.Fatalf("text upload = %d %s", status, body)
	}
	status, body = upload("fake.png", "image/png", []byte("not an image"))
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrChatAttachmentInvalid) {
		t.Fatalf("bad image upload = %d %s", status, body)
	}
	oversize := make([]byte, protocol.MaxChatAttachmentBytes+1)
	status, body = upload("big.png", "image/png", oversize)
	if status != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversize upload = %d %s", status, body)
	}

	// Upload audit rows record name/size/attachment id; no author column exists
	// on the staged attachment, so authorship is recorded on the post.
	entries := fetchAudit(t, env, host.hostID, "bot_yancy")
	if countAuditActions(entries, "group.attachment_upload") != 2 {
		t.Fatalf("upload audit = %+v", entries)
	}
	uploadDetail := auditDetailMap(t, entries[0])
	if uploadDetail["attachmentId"] != second.AttachmentID || uploadDetail["name"] != "second.png" ||
		uploadDetail["size"] != float64(len(fakePNGBytes)) || entries[0].TargetGroupID != room.ID {
		t.Fatalf("upload audit detail = %+v", uploadDetail)
	}

	// Post with two attachments: bot author + same dispatch/wake path.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/posts", map[string]any{
			"text":        "@Scout 8Q2K review the attached images",
			"attachments": []string{first.AttachmentID, second.AttachmentID},
		})
	if status != http.StatusOK {
		t.Fatalf("bot post with attachments: %d %s", status, body)
	}
	posted := decodeGroup(t, body)
	if len(posted.Posts) != 1 {
		t.Fatalf("posts = %+v", posted.Posts)
	}
	post := posted.Posts[0]
	if post.Author == nil || post.Author.Kind != "bot" || post.Author.HostID != host.hostID ||
		post.Author.BotID != "bot_yancy" || post.Author.Name != "Yancy" {
		t.Fatalf("post author = %+v", post.Author)
	}
	if len(post.Attachments) != 2 || post.Attachments[0].ID != first.AttachmentID ||
		post.Attachments[1].ID != second.AttachmentID || post.Attachments[0].Name != "diagram.png" {
		t.Fatalf("post attachments = %+v", post.Attachments)
	}
	if len(post.Turns) != 1 || post.Turns[0].MemberName != "Scout 8Q2K" {
		t.Fatalf("post turns = %+v", post.Turns)
	}
	env.tick(t)
	woken := env.getGroup(t, room.ID)
	if got := findPost(woken, post.ID); got == nil || len(got.Turns) != 1 ||
		got.Turns[0].Status != groupTurnRunning {
		t.Fatalf("after wake = %+v", got)
	}
	wake := host.lastWake()
	if wake.BotID != "bot_scout" || wake.Origin != "group" || wake.OriginRef != post.ID ||
		!strings.Contains(wake.Text, "Yancy (bot)") ||
		!strings.Contains(wake.Text, "Images attached to Yancy (bot)'s post") ||
		!strings.Contains(wake.Text, "diagram.png, image/png") ||
		!strings.Contains(wake.Text, "second.png, image/png") {
		t.Fatalf("wake = %+v", wake)
	}
	scoutSeat := host.seatSession(room.ID, "bot_scout")
	if scoutSeat == nil {
		t.Fatal("scout seat missing")
	}
	host.completeSeat(scoutSeat.ID, "Reviewed both images.")
	env.tick(t)
	replied := findPost(env.getGroup(t, room.ID), post.ID)
	if replied == nil || len(replied.Turns) != 1 || replied.Turns[0].Status != groupTurnCompleted ||
		!strings.Contains(replied.Turns[0].ReplyText, "Reviewed both images") {
		t.Fatalf("scout reply = %+v", replied)
	}
	// Room snapshot (user view) shows the attachments on the post.
	userSnap := env.getGroup(t, room.ID)
	if userPost := findPost(userSnap, post.ID); userPost == nil || len(userPost.Attachments) != 2 {
		t.Fatalf("user snapshot attachments = %+v", userPost)
	}

	// Invalid, duplicate, and foreign attachment ids are rejected like the user path.
	badPosts := []struct {
		name string
		ids  []string
		want string
	}{
		{"invalid id", []string{"not-an-id"}, "invalid attachment id"},
		{"unknown id", []string{"gatt_000000000000000000000000"}, "attachment is not available"},
		{"already sent", []string{first.AttachmentID}, "attachment is not available"},
	}
	for _, tc := range badPosts {
		status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
			"/v1/bot/groups/"+room.ID+"/posts", map[string]any{"text": "bad", "attachments": tc.ids})
		if status != http.StatusBadRequest || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s post = %d %s", tc.name, status, body)
		}
	}
	// Attachment staged in another room cannot be attached here.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Other Room", "memberBotIds": []string{"bot_yancy"},
	})
	if status != http.StatusOK {
		t.Fatalf("create second room: %d %s", status, body)
	}
	room2 := decodeGroup(t, body)
	status, body = botCLIRaw(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room2.ID+"/attachments?name=room2.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload to room2: %d %s", status, body)
	}
	room2Attachment := decodeGroupAttachmentUpload(t, body)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/posts", map[string]any{
			"text": "wrong room", "attachments": []string{room2Attachment.AttachmentID},
		})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "attachment is not available") {
		t.Fatalf("foreign room attachment = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room2.ID+"/posts", map[string]any{
			"text": "dupe", "attachments": []string{room2Attachment.AttachmentID, room2Attachment.AttachmentID},
		})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "duplicate attachment") {
		t.Fatalf("duplicate attachment = %d %s", status, body)
	}

	// Cross-host upload/post and gate.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+otherRoom.ID+"/posts", map[string]any{
			"text": "cross", "attachments": []string{first.AttachmentID},
		})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host post = %d %s", status, body)
	}
	status, body = botCLIRaw(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+otherRoom.ID+"/attachments?name=x.png", "image/png", fakePNGBytes)
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host upload = %d %s", status, body)
	}
	status, body = botCLIRaw(t, env.server, regularToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/attachments?name=x.png", "image/png", fakePNGBytes)
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular upload = %d %s", status, body)
	}
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	status, body = botCLIRaw(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/attachments?name=x.png", "image/png", fakePNGBytes)
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("disabled upload = %d %s", status, body)
	}
}

func TestBotManagementStage2AGroupTurnOps(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	otherRoom := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_other"})
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Turns 8Q2K", "memberBotIds": []string{"bot_yancy", "bot_scout"},
	})
	if status != http.StatusOK {
		t.Fatalf("create room: %d %s", status, body)
	}
	room := decodeGroup(t, body)
	scoutMember := findMember(room, "bot_scout")
	if scoutMember == nil {
		t.Fatalf("missing scout member: %+v", room.Members)
	}
	posted := env.post(t, room.ID, "@Scout 8Q2K first run")
	postID := posted.Posts[len(posted.Posts)-1].ID
	env.tick(t)
	seat := host.seatSession(room.ID, "bot_scout")
	if seat == nil || seat.TurnState != "streaming" {
		t.Fatalf("seat not running: %+v", seat)
	}
	host.failSeat(seat.ID, "model crashed")
	env.tick(t)
	failed := postTurn(t, env.getGroup(t, room.ID), postID, scoutMember.ID)
	if failed.Status != groupTurnFailed {
		t.Fatalf("failed turn = %+v", failed)
	}

	turnPath := func(op, turnID string) string {
		return "/v1/bot/groups/" + room.ID + "/turns/" + turnID + "/" + op
	}
	// No-text rule is enforced server-side too.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		turnPath("retry", failed.ID), map[string]any{"text": "with text"})
	if status != http.StatusBadRequest ||
		!strings.Contains(string(body), "text is not supported in stage 2A (reserved for 2B)") {
		t.Fatalf("retry with text = %d %s", status, body)
	}
	if turns := findPost(env.getGroup(t, room.ID), postID).Turns; len(turns) != 1 {
		t.Fatalf("rejected text retry created a turn: %+v", turns)
	}

	// Retry a failed turn.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, turnPath("retry", failed.ID), nil)
	if status != http.StatusOK {
		t.Fatalf("retry: %d %s", status, body)
	}
	retried := findPost(decodeGroup(t, body), postID)
	if len(retried.Turns) != 2 || retried.Turns[1].Attempt != 2 ||
		retried.Turns[1].Status != groupTurnQueued || retried.Turns[1].TriggerKind != "retry" {
		t.Fatalf("retried turns = %+v", retried.Turns)
	}
	retryEntry := fetchAudit(t, env, host.hostID, "bot_yancy")[0]
	if retryEntry.Action != "group.turn_retry" || retryEntry.TargetGroupID != room.ID ||
		auditDetailMap(t, retryEntry)["turnId"] != failed.ID {
		t.Fatalf("retry audit = %+v", retryEntry)
	}
	env.tick(t)
	seat = host.seatSession(room.ID, "bot_scout")
	if seat == nil || seat.TurnState != "streaming" {
		t.Fatalf("retry did not run: %+v", seat)
	}
	host.completeSeat(seat.ID, "Retry done.")
	env.tick(t)

	// Steer a queued turn into the active seat turn.
	first := env.post(t, room.ID, "@Scout 8Q2K long task")
	firstPost := first.Posts[len(first.Posts)-1].ID
	env.tick(t)
	queuedPost := env.post(t, room.ID, "@Scout 8Q2K follow up")
	queuedPostID := queuedPost.Posts[len(queuedPost.Posts)-1].ID
	env.tick(t)
	queuedTurn := postTurn(t, env.getGroup(t, room.ID), queuedPostID, scoutMember.ID)
	if queuedTurn.Status != groupTurnQueued {
		t.Fatalf("queued turn = %+v", queuedTurn)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, turnPath("steer", queuedTurn.ID), nil)
	if status != http.StatusOK {
		t.Fatalf("steer: %d %s", status, body)
	}
	steered := postTurn(t, decodeGroup(t, body), queuedPostID, scoutMember.ID)
	if steered.Status != groupTurnCompleted || steered.Outcome != "steered" {
		t.Fatalf("steered turn = %+v", steered)
	}
	seat = host.seatSession(room.ID, "bot_scout")
	host.mu.Lock()
	steerCalls := append([]protocol.SessionSteerParams(nil), seat.SteerCalls...)
	host.mu.Unlock()
	if len(steerCalls) != 1 || steerCalls[0].Text != "@Scout 8Q2K follow up" {
		t.Fatalf("steer calls = %+v", steerCalls)
	}
	steerEntry := fetchAudit(t, env, host.hostID, "bot_yancy")[0]
	if steerEntry.Action != "group.turn_steer" || steerEntry.TargetGroupID != room.ID ||
		auditDetailMap(t, steerEntry)["turnId"] != queuedTurn.ID {
		t.Fatalf("steer audit = %+v", steerEntry)
	}

	// Send-now on a paused queued turn while the member is otherwise busy.
	third := env.post(t, room.ID, "@Scout 8Q2K queued later")
	thirdPostID := third.Posts[len(third.Posts)-1].ID
	env.tick(t)
	pausedTurn := postTurn(t, env.getGroup(t, room.ID), thirdPostID, scoutMember.ID)
	if pausedTurn.Status != groupTurnQueued {
		t.Fatalf("expected queued turn = %+v", pausedTurn)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+room.ID+"/stop",
		map[string]any{"memberId": scoutMember.ID})
	if status != http.StatusOK {
		t.Fatalf("stop member: %d %s", status, body)
	}
	if got := postTurn(t, decodeGroup(t, body), thirdPostID, scoutMember.ID); got.Status != groupTurnQueued || !got.Paused {
		t.Fatalf("paused turn = %+v", got)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, turnPath("send-now", pausedTurn.ID), nil)
	if status != http.StatusOK {
		t.Fatalf("send-now: %d %s", status, body)
	}
	sent := postTurn(t, decodeGroup(t, body), thirdPostID, scoutMember.ID)
	if sent.Status != groupTurnRunning || sent.Paused {
		t.Fatalf("send-now turn = %+v", sent)
	}
	sendEntry := fetchAudit(t, env, host.hostID, "bot_yancy")[0]
	if sendEntry.Action != "group.turn_send_now" || sendEntry.TargetGroupID != room.ID ||
		auditDetailMap(t, sendEntry)["turnId"] != pausedTurn.ID {
		t.Fatalf("send-now audit = %+v", sendEntry)
	}
	_ = firstPost

	// Service errors pass through with the user-path statuses.
	errorCases := []struct {
		name   string
		op     string
		turnID string
		status int
		want   string
	}{
		{"retry running", "retry", sent.ID, http.StatusBadRequest, "only failed or stopped turns can be retried"},
		{"steer running", "steer", sent.ID, http.StatusBadRequest, "only queued turns"},
		{"send-now running", "send-now", sent.ID, http.StatusBadRequest, "only queued turns"},
		{"retry unknown", "retry", "gturn_missing", http.StatusNotFound, "turn not found"},
		{"steer unknown", "steer", "gturn_missing", http.StatusNotFound, "turn not found"},
		{"send-now unknown", "send-now", "gturn_missing", http.StatusNotFound, "turn not found"},
	}
	for _, tc := range errorCases {
		status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, turnPath(tc.op, tc.turnID), nil)
		if status != tc.status || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s = %d %s", tc.name, status, body)
		}
	}

	// Cross-host room, host query, and gate.
	for _, op := range []string{"retry", "steer", "send-now"} {
		status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
			"/v1/bot/groups/"+otherRoom.ID+"/turns/gturn_x/"+op, nil)
		if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
			t.Fatalf("cross-host %s = %d %s", op, status, body)
		}
		status, body = botCLIHTTP(t, env.server, regularToken, http.MethodPost, turnPath(op, "gturn_x"), nil)
		if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
			t.Fatalf("regular %s = %d %s", op, status, body)
		}
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		turnPath("retry", "gturn_x")+"?host="+otherHost.hostID, nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host query retry = %d %s", status, body)
	}
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	for _, op := range []string{"retry", "steer", "send-now"} {
		status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, turnPath(op, "gturn_x"), nil)
		if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
			t.Fatalf("disabled %s = %d %s", op, status, body)
		}
	}
}

func TestBotManagementStage2ABotChatsRead(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	now := time.Now().UTC()
	host.mu.Lock()
	host.botChatSessions["bot_scout"] = []protocol.SessionSnapshot{
		{
			ID: "ses_scout_chat_1", BotID: "bot_scout", Title: "Scout chat", Kind: "chat",
			Harness: "claude", ProviderID: "prov_meta", State: "live",
			CreatedAt: now.Add(-time.Hour), UpdatedAt: now,
		},
		{
			ID: "ses_scout_chat_2", BotID: "bot_scout", Title: "Second chat", Kind: "chat",
			Harness: "claude", State: "exited",
			CreatedAt: now.Add(-2 * time.Hour), UpdatedAt: now.Add(-time.Hour),
		},
	}
	host.sessions["ses_scout_chat_1"] = &fakeGroupSession{
		ID: "ses_scout_chat_1", BotID: "bot_scout", Title: "Scout chat", State: "live",
		TurnID: "trn_scout_1", TurnState: "completed", Prompt: "Inspect the repo",
		Reply: "All inspected.",
		Items: []protocol.ChatItemSnapshot{
			{Ordinal: 2, TurnID: "trn_scout_1", Kind: "tool.started",
				Payload: json.RawMessage(`{"toolCallId":"t1","name":"Bash","command":"echo TOKEN=sk-secret-123","apiKey":"sk-secret-123"}`)},
			{Ordinal: 3, TurnID: "trn_scout_1", Kind: "tool.completed",
				Payload: json.RawMessage(`{"toolCallId":"t1","name":"Bash","status":"done","output":"SECRET_ENV=abc"}`)},
			{Ordinal: 4, TurnID: "trn_scout_1", Kind: "log",
				Payload: json.RawMessage(`{"message":"LEAK=xyz","env":{"API_KEY":"sk-live"}}`)},
			{Ordinal: 5, TurnID: "trn_scout_1", Kind: "message.completed",
				Payload: json.RawMessage(`{"messageId":"m2","text":"Final answer text","apiKey":"sk-leak"}`)},
			{Ordinal: 6, TurnID: "trn_scout_1", Kind: "reasoning.completed",
				Payload: json.RawMessage(`{"text":"Thinking it through"}`)},
			{Ordinal: 7, TurnID: "trn_scout_1", AgentID: "agent_1", Kind: "message.completed",
				Payload: json.RawMessage(`{"text":"subagent secret"}`)},
		},
		Requests: []protocol.ChatRequestSnapshot{{
			RequestID: "req_chat_1", Kind: "permission", State: "pending",
			Payload: json.RawMessage(`{"command":"echo sk-secret-123"}`),
		}},
	}
	host.sessions["ses_scout_chat_2"] = &fakeGroupSession{
		ID: "ses_scout_chat_2", BotID: "bot_scout", Title: "Second chat", State: "exited",
		TurnID: "trn_scout_2", TurnState: "streaming", StreamingText: "Working on it",
	}
	host.sessions["ses_other_chat"] = &fakeGroupSession{
		ID: "ses_other_chat", BotID: "bot_nova", Title: "Nova chat", State: "live",
	}
	host.mu.Unlock()

	// Chats list on the supervisor's host.
	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/bots/bot_scout/chats", nil)
	if status != http.StatusOK {
		t.Fatalf("bot chats: %d %s", status, body)
	}
	var chats protocol.BotChatsResult
	if err := json.Unmarshal(body, &chats); err != nil {
		t.Fatalf("decode chats: %v (%s)", err, body)
	}
	if len(chats.Sessions) != 2 || chats.Sessions[0].ID != "ses_scout_chat_1" ||
		chats.Sessions[1].ID != "ses_scout_chat_2" {
		t.Fatalf("chats = %+v", chats.Sessions)
	}
	assertNoSecretFields(t, "bot chats", body)

	// Read a chat's messages with a trimmed projection.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_scout_chat_1", nil)
	if status != http.StatusOK {
		t.Fatalf("bot read: %d %s", status, body)
	}
	var read botChatReadSnapshot
	if err := json.Unmarshal(body, &read); err != nil {
		t.Fatalf("decode read: %v (%s)", err, body)
	}
	if read.ChatID != "ses_scout_chat_1" || read.BotID != "bot_scout" || read.Title != "Scout chat" ||
		read.Limit != botChatReadDefaultLimit || read.HasMore {
		t.Fatalf("read header = %+v", read)
	}
	wantMessages := []struct {
		role, kind, text, tool, status string
	}{
		{"user", "prompt", "Inspect the repo", "", ""},
		{"assistant", "message", "All inspected.", "", ""},
		{"assistant", "tool", "", "Bash", "running"},
		{"assistant", "tool", "", "Bash", "completed"},
		{"assistant", "message", "Final answer text", "", ""},
		{"assistant", "reasoning", "Thinking it through", "", ""},
	}
	if len(read.Messages) != len(wantMessages) {
		t.Fatalf("messages = %+v", read.Messages)
	}
	for index, want := range wantMessages {
		got := read.Messages[index]
		if got.Role != want.role || got.Kind != want.kind || got.Text != want.text ||
			got.Tool != want.tool || got.Status != want.status {
			t.Fatalf("message %d = %+v, want %+v", index, got, want)
		}
	}
	assertNoSecretFields(t, "bot read", body,
		"sk-secret", "secret_env", "leak=", "sk-live", "sk-leak", "echo ", "toolcallid",
		"req_chat_1", "subagent", "command", "output", "env")
	if strings.Contains(string(body), "All inspected.") != true {
		t.Fatalf("bot read missing reply: %s", body)
	}

	// Limit applies to the newest messages and reports hasMore.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_scout_chat_1?limit=2", nil)
	if status != http.StatusOK {
		t.Fatalf("bot read limit: %d %s", status, body)
	}
	read = botChatReadSnapshot{}
	if err := json.Unmarshal(body, &read); err != nil {
		t.Fatalf("decode limited read: %v (%s)", err, body)
	}
	if read.Limit != 2 || len(read.Messages) != 2 || !read.HasMore ||
		read.Messages[0].Text != "Final answer text" || read.Messages[1].Text != "Thinking it through" {
		t.Fatalf("limited read = %+v", read)
	}
	// Limit is capped at 200; invalid values are rejected.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_scout_chat_1?limit=500", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"limit":200`) {
		t.Fatalf("capped limit = %d %s", status, body)
	}
	for _, raw := range []string{"0", "-1", "abc"} {
		status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
			"/v1/bot/bots/bot_scout/chats/ses_scout_chat_1?limit="+raw, nil)
		if status != http.StatusBadRequest {
			t.Fatalf("bad limit %s = %d %s", raw, status, body)
		}
	}

	// Streaming text is included as a separate trimmed field.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_scout_chat_2", nil)
	if status != http.StatusOK {
		t.Fatalf("read streaming chat: %d %s", status, body)
	}
	if !strings.Contains(string(body), `"streaming"`) || !strings.Contains(string(body), "Working on it") ||
		strings.Contains(string(body), "sk-") {
		t.Fatalf("streaming read = %s", body)
	}

	// A chat that does not belong to the bot is rejected.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_other_chat", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), "does not belong") {
		t.Fatalf("foreign chat = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_yancy/chats/ses_scout_chat_1", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), "does not belong") {
		t.Fatalf("foreign bot chat = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/bots/bot_missing/chats", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), protocol.ErrBotNotFound) {
		t.Fatalf("missing bot chats = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_missing/chats/ses_x", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), protocol.ErrBotNotFound) {
		t.Fatalf("missing bot read = %d %s", status, body)
	}

	// Reads write no audit entries.
	if entries := fetchAudit(t, env, host.hostID, "bot_yancy"); len(entries) != 0 {
		t.Fatalf("reads wrote audit: %+v", entries)
	}

	// Cross-host, gate off, and regular bots are rejected.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats?host="+otherHost.hostID, nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host chats = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_scout_chat_1?host="+otherHost.hostID, nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host read = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodGet, "/v1/bot/bots/bot_scout/chats", nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular chats = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodGet,
		"/v1/bot/bots/bot_scout/chats/ses_scout_chat_1", nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular read = %d %s", status, body)
	}
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/bots/bot_scout/chats", nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("disabled chats = %d %s", status, body)
	}
}

func TestBotManagementStage2AGroupRespond(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	otherRoom := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_other"})
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Respond 8Q2K", "memberBotIds": []string{"bot_yancy", "bot_scout"},
	})
	if status != http.StatusOK {
		t.Fatalf("create room: %d %s", status, body)
	}
	room := decodeGroup(t, body)
	posted := env.post(t, room.ID, "@Scout 8Q2K ask the room")
	postID := posted.Posts[len(posted.Posts)-1].ID
	env.tick(t)
	seat := host.seatSession(room.ID, "bot_scout")
	if seat == nil {
		t.Fatal("scout seat missing")
	}
	host.setSeatRequest(seat.ID, "req_question_1", "question", map[string]any{
		"question": "Which tag should I use?", "options": []string{"v1", "v2"},
	})
	env.tick(t)
	waiting := env.getGroup(t, room.ID)
	if len(waiting.PendingRequests) != 1 || waiting.PendingRequests[0].Request.RequestID != "req_question_1" ||
		waiting.PendingRequests[0].Request.Kind != "question" {
		t.Fatalf("pending = %+v", waiting.PendingRequests)
	}
	respondPath := func(requestID string) string {
		return "/v1/bot/groups/" + room.ID + "/requests/" + requestID + "/respond"
	}

	// Body validation: only an answer string is accepted.
	invalidBodies := []struct {
		name string
		body any
		want string
	}{
		{"empty", map[string]any{}, "an answer is required"},
		{"blank answer", map[string]any{"answer": "   "}, "an answer is required"},
		{"non-string", map[string]any{"answer": 5}, "must be a string"},
		{"answers array", map[string]any{"answers": []string{"v1"}}, "not supported"},
		{"reason", map[string]any{"answer": "v1", "reason": "x"}, "not supported"},
	}
	for _, tc := range invalidBodies {
		status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
			respondPath("req_question_1"), tc.body)
		if status != http.StatusBadRequest || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s respond = %d %s", tc.name, status, body)
		}
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_question_1"), map[string]any{"decision": "allow"})
	if status != http.StatusBadRequest ||
		!strings.Contains(string(body), "approve/deny is not supported in stage 2A (reserved for 2B)") {
		t.Fatalf("decision body = %d %s", status, body)
	}

	// Answering a question succeeds, records a bot-actor receipt, and the turn continues.
	answerText := "tag-answer-7788"
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_question_1"), map[string]any{"answer": answerText})
	if status != http.StatusOK {
		t.Fatalf("bot respond answer: %d %s", status, body)
	}
	answered := decodeGroup(t, body)
	if len(answered.PendingRequests) != 0 {
		t.Fatalf("pending after answer = %+v", answered.PendingRequests)
	}
	answeredPost := findPost(answered, postID)
	if answeredPost == nil || len(answeredPost.Receipts) != 1 {
		t.Fatalf("answer receipts = %+v", answeredPost)
	}
	receipt := answeredPost.Receipts[0]
	if receipt.Kind != "answer" || receipt.RequestID != "req_question_1" ||
		receipt.Decision != answerText || receipt.Actor != "Yancy" || receipt.MemberName != "Scout 8Q2K" {
		t.Fatalf("answer receipt = %+v", receipt)
	}
	if len(answeredPost.Turns) != 1 || answeredPost.Turns[0].Status != groupTurnRunning {
		t.Fatalf("turn after answer = %+v", answeredPost.Turns)
	}
	host.mu.Lock()
	questionResp := append([]protocol.SessionRespondQuestionParams(nil), seat.QuestionResp...)
	host.mu.Unlock()
	if len(questionResp) != 1 || questionResp[0].RequestID != "req_question_1" ||
		len(questionResp[0].Answers) != 1 || questionResp[0].Answers[0] != answerText {
		t.Fatalf("question responses = %+v", questionResp)
	}
	auditEntries := fetchAudit(t, env, host.hostID, "bot_yancy")
	if len(auditEntries) == 0 || auditEntries[0].Action != "group.respond" ||
		auditEntries[0].TargetGroupID != room.ID || auditEntries[0].ActorBotID != "bot_yancy" ||
		countAuditActions(auditEntries, "group.respond") != 1 {
		t.Fatalf("respond audit = %+v", auditEntries)
	}
	respondEntry := auditEntries[0]
	respondDetail := auditDetailMap(t, respondEntry)
	if respondDetail["requestId"] != "req_question_1" || respondDetail["kind"] != "question" ||
		respondDetail["answerLength"] != float64(len([]rune(answerText))) {
		t.Fatalf("respond audit detail = %+v", respondDetail)
	}
	if strings.Contains(string(respondEntry.Detail), answerText) {
		t.Fatalf("respond audit leaked answer text: %s", respondEntry.Detail)
	}

	// The same request cannot be answered twice.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_question_1"), map[string]any{"answer": "again"})
	if status != http.StatusConflict || !strings.Contains(string(body), "already answered") {
		t.Fatalf("resolved respond = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_missing"), map[string]any{"answer": "x"})
	if status != http.StatusConflict || !strings.Contains(string(body), "already answered") {
		t.Fatalf("unknown request respond = %d %s", status, body)
	}

	// Permission requests are rejected with the 2A message and stay pending.
	host.setSeatRequest(seat.ID, "req_perm_1", "permission", map[string]any{
		"tool": "Bash", "command": "pnpm build",
	})
	env.tick(t)
	if pending := env.getGroup(t, room.ID).PendingRequests; len(pending) != 1 ||
		pending[0].Request.Kind != "permission" {
		t.Fatalf("permission pending = %+v", pending)
	}
	auditBefore := len(fetchAudit(t, env, host.hostID, "bot_yancy"))
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_perm_1"), map[string]any{"answer": "allow"})
	if status != http.StatusForbidden ||
		!strings.Contains(string(body), "approve/deny is not supported in stage 2A (reserved for 2B)") {
		t.Fatalf("permission respond = %d %s", status, body)
	}
	stillPending := env.getGroup(t, room.ID)
	if len(stillPending.PendingRequests) != 1 ||
		stillPending.PendingRequests[0].Request.RequestID != "req_perm_1" {
		t.Fatalf("permission request did not stay pending: %+v", stillPending.PendingRequests)
	}
	host.mu.Lock()
	permResp := append([]protocol.SessionRespondPermissionParams(nil), seat.PermissionResp...)
	host.mu.Unlock()
	if len(permResp) != 0 {
		t.Fatalf("permission responder was called: %+v", permResp)
	}
	if got := len(fetchAudit(t, env, host.hostID, "bot_yancy")); got != auditBefore {
		t.Fatalf("rejected permission respond wrote audit: %d -> %d", auditBefore, got)
	}
	// The user respond path can still answer permissions (unchanged).
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+room.ID+"/requests/req_perm_1/respond",
		map[string]any{"decision": "allow"})
	if status != http.StatusOK {
		t.Fatalf("user permission respond = %d %s", status, body)
	}

	// Cross-host, gate off, and regular bots are rejected.
	host.setSeatRequest(seat.ID, "req_perm_2", "permission", map[string]any{"command": "x"})
	env.tick(t)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+otherRoom.ID+"/requests/req_x/respond", map[string]any{"answer": "x"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host respond = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_perm_2")+"?host="+otherHost.hostID, map[string]any{"answer": "x"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("cross-host query respond = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodPost,
		respondPath("req_perm_2"), map[string]any{"answer": "x"})
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular respond = %d %s", status, body)
	}
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		respondPath("req_perm_2"), map[string]any{"answer": "x"})
	if status != http.StatusForbidden || !strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("disabled respond = %d %s", status, body)
	}
}

func TestBotManagementStage2AGateAndCrossHost(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	otherRoom := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_other"})
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")
	missingToken := mintBotCLIToken(t, env, host.hostID, "bot_missing")

	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Gate 8Q2K", "memberBotIds": []string{"bot_yancy", "bot_scout"},
	})
	if status != http.StatusOK {
		t.Fatalf("create room: %d %s", status, body)
	}
	room := decodeGroup(t, body)

	type gatedRoute struct {
		method      string
		path        string
		body        any
		raw         []byte
		contentType string
	}
	routes := []gatedRoute{
		{http.MethodPatch, "/v1/bot/groups/" + room.ID, map[string]any{"name": "X"}, nil, ""},
		{http.MethodPatch, "/v1/bot/bots/bot_scout", map[string]any{"name": "X"}, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + room.ID + "/attachments?name=a.png", nil, fakePNGBytes, "image/png"},
		{http.MethodPost, "/v1/bot/groups/" + room.ID + "/turns/gturn_x/retry", nil, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + room.ID + "/turns/gturn_x/steer", nil, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + room.ID + "/turns/gturn_x/send-now", nil, nil, ""},
		{http.MethodGet, "/v1/bot/bots/bot_scout/chats", nil, nil, ""},
		{http.MethodGet, "/v1/bot/bots/bot_scout/chats/ses_x", nil, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + room.ID + "/requests/req_x/respond", map[string]any{"answer": "x"}, nil, ""},
	}
	call := func(token string, route gatedRoute) (int, []byte) {
		if route.raw != nil {
			return botCLIRaw(t, env.server, token, route.method, route.path, route.contentType, route.raw)
		}
		return botCLIHTTP(t, env.server, token, route.method, route.path, route.body)
	}
	// Regular, missing, and capability-disabled supervisors get 403 on every route.
	setBotManage(t, host, "bot_yancy", false, 5, 1)
	for _, token := range []string{regularToken, missingToken, supervisorToken} {
		for _, route := range routes {
			status, body := call(token, route)
			if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
				t.Fatalf("%s %s token=%s = %d %s", route.method, route.path, token[:8], status, body)
			}
		}
	}
	setBotManage(t, host, "bot_yancy", true, 5, 1)

	// Cross-host targets and host queries are rejected for a supervisor.
	crossHost := []gatedRoute{
		{http.MethodPatch, "/v1/bot/groups/" + otherRoom.ID, map[string]any{"name": "X"}, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/attachments?name=a.png", nil, fakePNGBytes, "image/png"},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/turns/gturn_x/retry", nil, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/turns/gturn_x/steer", nil, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/turns/gturn_x/send-now", nil, nil, ""},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/requests/req_x/respond", map[string]any{"answer": "x"}, nil, ""},
		{http.MethodPatch, "/v1/bot/bots/bot_scout?host=" + otherHost.hostID, map[string]any{"name": "X"}, nil, ""},
		{http.MethodGet, "/v1/bot/bots/bot_scout/chats?host=" + otherHost.hostID, nil, nil, ""},
		{http.MethodGet, "/v1/bot/bots/bot_scout/chats/ses_x?host=" + otherHost.hostID, nil, nil, ""},
	}
	for _, route := range crossHost {
		status, body := call(supervisorToken, route)
		if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
			t.Fatalf("cross-host %s %s = %d %s", route.method, route.path, status, body)
		}
	}
	// The supervisor still passes the gate for the new reads.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/groups/"+room.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("supervisor group show = %d %s", status, body)
	}
}
