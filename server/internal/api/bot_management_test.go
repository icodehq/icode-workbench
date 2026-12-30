package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

func mintBotCLIToken(t *testing.T, env *groupTestEnv, hostID, botID string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var minted protocol.BotCLITokenResult
	if err := env.conns[hostID].Call(ctx, protocol.MethodHostBotCLIToken,
		protocol.BotCLITokenParams{BotID: botID, ChatID: "ses_chat_" + botID}, &minted); err != nil {
		t.Fatalf("mint token for %s: %v", botID, err)
	}
	return minted.Token
}

func setBotManage(t *testing.T, host *fakeGroupHost, botID string, enabled bool, maxSubBots, maxDepth int) {
	t.Helper()
	host.mu.Lock()
	defer host.mu.Unlock()
	bot, ok := host.bots[botID]
	if !ok {
		t.Fatalf("missing bot %s", botID)
	}
	bot.ManageBots = &protocol.BotManageBots{Enabled: enabled, MaxSubBots: maxSubBots, MaxDepth: maxDepth}
	host.bots[botID] = bot
}

func configureBot(host *fakeGroupHost, botID string, update func(*protocol.BotSnapshot)) {
	host.mu.Lock()
	defer host.mu.Unlock()
	bot := host.bots[botID]
	update(&bot)
	host.bots[botID] = bot
}

type testPublicBot struct {
	ID             string                 `json:"id"`
	Name           string                 `json:"name"`
	Role           string                 `json:"role"`
	Harness        string                 `json:"harness"`
	ProviderID     string                 `json:"providerId"`
	PermissionMode string                 `json:"permissionMode"`
	Model          string                 `json:"model"`
	ManageBots     protocol.BotManageBots `json:"manageBots"`
	CreatedBy      *protocol.BotLineage   `json:"createdBy,omitempty"`
	CreatedAt      time.Time              `json:"createdAt"`
	UpdatedAt      time.Time              `json:"updatedAt"`
}

type testAuditEntry struct {
	ID            string          `json:"id"`
	ActorHostID   string          `json:"actorHostId"`
	ActorBotID    string          `json:"actorBotId"`
	ActorChatID   string          `json:"actorChatId"`
	Action        string          `json:"action"`
	TargetHostID  string          `json:"targetHostId"`
	TargetBotID   string          `json:"targetBotId"`
	TargetGroupID string          `json:"targetGroupId"`
	Detail        json.RawMessage `json:"detail"`
	CreatedAt     time.Time       `json:"createdAt"`
}

func decodeTestPublicBot(t *testing.T, body []byte) testPublicBot {
	t.Helper()
	var response struct {
		Bot testPublicBot `json:"bot"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("decode bot: %v (%s)", err, body)
	}
	return response.Bot
}

func fetchAudit(t *testing.T, env *groupTestEnv, hostID, botID string) []testAuditEntry {
	t.Helper()
	status, body := adminDo(t, env.server, http.MethodGet,
		"/v1/hosts/"+hostID+"/bots/"+botID+"/audit", nil)
	if status != http.StatusOK {
		t.Fatalf("audit: %d %s", status, body)
	}
	var response struct {
		Entries []testAuditEntry `json:"entries"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("decode audit: %v (%s)", err, body)
	}
	return response.Entries
}

func TestBotManagementGateAndExistingBotRoutes(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	configureBot(host, "bot_yancy", func(bot *protocol.BotSnapshot) {
		bot.PermissionMode = "accept-edits"
	})
	regularToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")
	missingToken := mintBotCLIToken(t, env, host.hostID, "bot_missing")
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")

	gated := []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, "/v1/bot/me", nil},
		{http.MethodGet, "/v1/bot/bots", nil},
		{http.MethodGet, "/v1/bot/bots/bot_yancy", nil},
		{http.MethodPost, "/v1/bot/bots", map[string]any{"name": "Scout"}},
		{http.MethodGet, "/v1/bot/groups", nil},
		{http.MethodGet, "/v1/bot/groups/grp_missing", nil},
		{http.MethodPost, "/v1/bot/groups", map[string]any{"name": "Room", "memberBotIds": []string{"bot_yancy"}}},
		{http.MethodPost, "/v1/bot/groups/grp_missing/members", map[string]any{"botId": "bot_yancy"}},
		{http.MethodDelete, "/v1/bot/groups/grp_missing/members/gmem_missing", nil},
		{http.MethodPost, "/v1/bot/groups/grp_missing/posts", map[string]any{"text": "hello"}},
	}
	for _, token := range []string{regularToken, missingToken} {
		for _, route := range gated {
			status, body := botCLIHTTP(t, env.server, token, route.method, route.path, route.body)
			if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
				t.Fatalf("%s %s with token %q = %d %s", route.method, route.path, token[:8], status, body)
			}
		}
	}

	// Existing CLI routes stay open to every bot and are not gated on manageBots.
	status, body := botCLIHTTP(t, env.server, regularToken, http.MethodGet, "/v1/bot/workers", nil)
	if status != http.StatusOK {
		t.Fatalf("regular worker list = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodGet, "/v1/bot/repos", nil)
	if status != http.StatusOK {
		t.Fatalf("regular repo list = %d %s", status, body)
	}
	// Worker routes are still reachable for a regular bot (validation, not the supervisor gate, rejects a bad start).
	status, body = botCLIHTTP(t, env.server, regularToken, http.MethodPost, "/v1/bot/workers", map[string]any{})
	if status == http.StatusForbidden || strings.Contains(string(body), "cannot manage bots") {
		t.Fatalf("regular worker start was gated: %d %s", status, body)
	}

	// Supervisor passes the gate for reads and sees its quotas.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/me", nil)
	if status != http.StatusOK {
		t.Fatalf("supervisor me = %d %s", status, body)
	}
	var me struct {
		HostID        string `json:"hostId"`
		BotID         string `json:"botId"`
		CanManageBots bool   `json:"canManageBots"`
		Quotas        struct {
			MaxSubBots   int `json:"maxSubBots"`
			MaxDepth     int `json:"maxDepth"`
			SubBotCount  int `json:"subBotCount"`
			HostMaxBots  int `json:"hostMaxBots"`
			HostBotCount int `json:"hostBotCount"`
		} `json:"quotas"`
	}
	if err := json.Unmarshal(body, &me); err != nil || !me.CanManageBots || me.HostID != host.hostID ||
		me.BotID != "bot_yancy" || me.Quotas.MaxSubBots != 5 || me.Quotas.MaxDepth != 1 ||
		me.Quotas.HostMaxBots != maxBotsPerHost || me.Quotas.HostBotCount != 2 {
		t.Fatalf("me = %+v (%s)", me, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/bots", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"id":"bot_yancy"`) ||
		strings.Contains(string(body), "instructions") {
		t.Fatalf("supervisor bots = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/bots/bot_nova", nil)
	if status != http.StatusOK || strings.Contains(string(body), "instructions") {
		t.Fatalf("supervisor bot show = %d %s", status, body)
	}
}

func TestBotManagementOwnerUpdateAndCreateCeiling(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	configureBot(host, "bot_yancy", func(bot *protocol.BotSnapshot) {
		bot.PermissionMode = "auto"
		bot.Model = "claude-sonnet-4-5"
	})
	// Partial owner PATCH keeps default quotas; a full PATCH sets them.
	status, body := groupHTTP(t, env, http.MethodPatch, "/v1/hosts/"+host.hostID+"/bots/bot_yancy", map[string]any{
		"manageBots": map[string]any{"enabled": true},
	})
	if status != http.StatusOK {
		t.Fatalf("owner enable manageBots: %d %s", status, body)
	}
	enabled := decodeTestPublicBot(t, body)
	if !enabled.ManageBots.Enabled || enabled.ManageBots.MaxSubBots != 5 || enabled.ManageBots.MaxDepth != 1 {
		t.Fatalf("partial manageBots = %+v", enabled.ManageBots)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/hosts/"+host.hostID+"/bots/bot_yancy", map[string]any{
		"manageBots": map[string]any{"enabled": true, "maxSubBots": 1, "maxDepth": 1},
	})
	if status != http.StatusOK || decodeTestPublicBot(t, body).ManageBots.MaxSubBots != 1 {
		t.Fatalf("owner quotas: %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/hosts/"+host.hostID+"/bots/bot_yancy", map[string]any{
		"manageBots": map[string]any{"enabled": true, "maxSubBots": 21, "maxDepth": 1},
	})
	if status != http.StatusBadRequest {
		t.Fatalf("invalid owner quotas: %d %s", status, body)
	}
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")

	// Ceiling and reserved-field rejections happen before any host write.
	rejections := []struct {
		name   string
		body   map[string]any
		status int
		want   string
	}{
		{"permission mode", map[string]any{"name": "A", "permissionMode": "full-access"}, 400, "exceeds"},
		{"unknown permission mode", map[string]any{"name": "A", "permissionMode": "root"}, 400, "unknown permission"},
		{"harness", map[string]any{"name": "A", "harness": "codex"}, 400, "harness"},
		{"model", map[string]any{"name": "A", "model": "other-model"}, 400, "model"},
		{"provider", map[string]any{"name": "A", "providerId": "prov_other"}, 400, "provider"},
		{"coordinator approvals", map[string]any{"name": "A", "coordinatorApprovals": true}, 400, "coordinatorApprovals"},
		{"workspace path", map[string]any{"name": "A", "workspacePath": "/tmp/x"}, 400, "workspacePath"},
		{"manageBots", map[string]any{"name": "A", "manageBots": map[string]any{"enabled": true}}, 400, "manageBots"},
		{"createdBy", map[string]any{"name": "A", "createdBy": map[string]any{"hostId": "h", "botId": "b"}}, 400, "createdBy"},
		{"id", map[string]any{"name": "A", "id": "bot_custom"}, 400, "id"},
		{"missing name", map[string]any{"name": "  "}, 400, "name"},
	}
	for _, tc := range rejections {
		status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/bots", tc.body)
		if status != tc.status || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s create = %d %s", tc.name, status, body)
		}
	}
	host.mu.Lock()
	hostCount := len(host.bots)
	host.mu.Unlock()
	if hostCount != 2 {
		t.Fatalf("rejected creates touched host bots: %d", hostCount)
	}

	// Successful create inherits the supervisor ceiling and lineage.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/bots", map[string]any{
		"name": "Scout 8Q2K", "role": "Researcher", "instructions": "Find things.",
		"harness": "claude", "model": "claude-sonnet-4-5", "permissionMode": "ask",
	})
	if status != http.StatusOK {
		t.Fatalf("create scout: %d %s", status, body)
	}
	scout := decodeTestPublicBot(t, body)
	if scout.Name != "Scout 8Q2K" || scout.Harness != "claude" || scout.PermissionMode != "ask" ||
		scout.Model != "claude-sonnet-4-5" || scout.ManageBots.Enabled ||
		scout.ManageBots.MaxSubBots != 5 || scout.ManageBots.MaxDepth != 1 ||
		scout.CreatedBy == nil || scout.CreatedBy.HostID != host.hostID || scout.CreatedBy.BotID != "bot_yancy" {
		t.Fatalf("scout = %+v", scout)
	}
	if strings.Contains(string(body), "instructions") || strings.Contains(string(body), "Find things") {
		t.Fatalf("public bot leaks instructions: %s", body)
	}
	entries := fetchAudit(t, env, host.hostID, "bot_yancy")
	if len(entries) != 1 || entries[0].Action != "bot.create" || entries[0].TargetBotID != scout.ID ||
		entries[0].ActorBotID != "bot_yancy" || entries[0].ActorChatID != "ses_chat_bot_yancy" {
		t.Fatalf("create audit = %+v", entries)
	}
	targetEntries := fetchAudit(t, env, host.hostID, scout.ID)
	if len(targetEntries) != 1 || targetEntries[0].ID != entries[0].ID {
		t.Fatalf("target audit = %+v", targetEntries)
	}

	// maxSubBots quota rejects a second child without partial creation.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/bots", map[string]any{"name": "Second"})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrQuotaExceeded) ||
		!strings.Contains(string(body), "sub-bot quota") {
		t.Fatalf("sub-bot quota = %d %s", status, body)
	}
	host.mu.Lock()
	hostCount = len(host.bots)
	host.mu.Unlock()
	if hostCount != 3 {
		t.Fatalf("quota rejection created a bot: %d", hostCount)
	}

	// A child cannot create even if the owner grants it manageBots.
	setBotManage(t, host, scout.ID, true, 5, 1)
	childToken := mintBotCLIToken(t, env, host.hostID, scout.ID)
	status, body = botCLIHTTP(t, env.server, childToken, http.MethodPost, "/v1/bot/bots", map[string]any{"name": "Grandchild"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
		t.Fatalf("child create = %d %s", status, body)
	}

	// maxDepth 0 blocks creation by an owner-created supervisor.
	setBotManage(t, host, "bot_yancy", true, 5, 0)
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/bots", map[string]any{"name": "Depth Blocked"})
	if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) ||
		!strings.Contains(string(body), "depth") {
		t.Fatalf("maxDepth 0 = %d %s", status, body)
	}
}

func TestBotManagementHostMaxBots(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_yancy", "Yancy", "Coordinator"))
	setBotManage(t, host, "bot_yancy", true, 20, 1)
	host.mu.Lock()
	for index := 1; index < maxBotsPerHost; index++ {
		id := "bot_extra_" + string(rune('a'+index))
		host.bots[id] = testGroupBot(id, id, "Helper")
	}
	host.mu.Unlock()
	token := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	status, body := botCLIHTTP(t, env.server, token, http.MethodPost, "/v1/bot/bots", map[string]any{"name": "Overflow"})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrQuotaExceeded) ||
		!strings.Contains(string(body), "host bot limit") {
		t.Fatalf("host max bots = %d %s", status, body)
	}
	host.mu.Lock()
	count := len(host.bots)
	host.mu.Unlock()
	if count != maxBotsPerHost {
		t.Fatalf("host bot count = %d", count)
	}
}

func TestBotManagementGroupOpsAuditAndRoomLoop(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_yancy", "Yancy", "Coordinator"),
		testGroupBot("bot_scout", "Scout 8Q2K", "Researcher"),
		testGroupBot("bot_nova", "Nova", "Chief of Staff"),
	)
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	configureBot(host, "bot_yancy", func(bot *protocol.BotSnapshot) {
		bot.PermissionMode = "accept-edits"
	})
	setBotManage(t, host, "bot_nova", true, 5, 1)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_other", "Other", "Helper"))
	otherRoom := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_other"})
	supervisorToken := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	novaToken := mintBotCLIToken(t, env, host.hostID, "bot_nova")

	// Create a room on the actor's host with Yancy and Scout.
	status, body := botCLIHTTP(t, env.server, supervisorToken, http.MethodPost, "/v1/bot/groups", map[string]any{
		"name": "Team 8Q2K", "memberBotIds": []string{"bot_yancy", "bot_scout"},
	})
	if status != http.StatusOK {
		t.Fatalf("bot group create: %d %s", status, body)
	}
	room := decodeGroup(t, body)
	if room.Name != "Team 8Q2K" || len(room.Members) != 2 || findMember(room, "bot_yancy") == nil ||
		findMember(room, "bot_scout") == nil {
		t.Fatalf("created room = %+v", room)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/groups", nil)
	if status != http.StatusOK || !strings.Contains(string(body), room.ID) ||
		strings.Contains(string(body), otherRoom.ID) {
		t.Fatalf("bot group list = %d %s", status, body)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodGet, "/v1/bot/groups/"+room.ID, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"name":"Team 8Q2K"`) {
		t.Fatalf("bot group show = %d %s", status, body)
	}

	// Host scope checks reject cross-host rooms, members, and host queries.
	crossHost := []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, "/v1/bot/groups/" + otherRoom.ID, nil},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/members", map[string]any{"botId": "bot_scout"}},
		{http.MethodDelete, "/v1/bot/groups/" + otherRoom.ID + "/members/gmem_any", nil},
		{http.MethodPost, "/v1/bot/groups/" + otherRoom.ID + "/posts", map[string]any{"text": "hi"}},
		{http.MethodGet, "/v1/bot/bots?host=" + otherHost.hostID, nil},
		{http.MethodGet, "/v1/bot/bots/bot_scout?host=" + otherHost.hostID, nil},
		{http.MethodGet, "/v1/bot/groups?host=" + otherHost.hostID, nil},
		{http.MethodPost, "/v1/bot/groups", map[string]any{"name": "Cross", "members": []map[string]any{{"hostId": otherHost.hostID, "botId": "bot_other"}}}},
		{http.MethodPost, "/v1/bot/groups/" + room.ID + "/members", map[string]any{"hostId": otherHost.hostID, "botId": "bot_scout"}},
	}
	for _, route := range crossHost {
		status, body := botCLIHTTP(t, env.server, supervisorToken, route.method, route.path, route.body)
		if status != http.StatusForbidden || !strings.Contains(string(body), protocol.ErrForbidden) {
			t.Fatalf("cross-host %s %s = %d %s", route.method, route.path, status, body)
		}
	}

	// Add Nova; a duplicate add conflicts; non-member Nova cannot post.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/members", map[string]any{"botId": "bot_nova"})
	if status != http.StatusOK {
		t.Fatalf("add member: %d %s", status, body)
	}
	withNova := decodeGroup(t, body)
	if len(withNova.Members) != 3 || findMember(withNova, "bot_nova") == nil {
		t.Fatalf("after add = %+v", withNova.Members)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/members", map[string]any{"botId": "bot_nova"})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupMemberConflict) {
		t.Fatalf("duplicate add = %d %s", status, body)
	}

	// Remove Nova (no active work) and add back later.
	novaMember := findMember(withNova, "bot_nova")
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodDelete,
		"/v1/bot/groups/"+room.ID+"/members/"+novaMember.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("remove member: %d %s", status, body)
	}
	if findMember(decodeGroup(t, body), "bot_nova") != nil {
		t.Fatal("removed member still present")
	}

	// Post as Yancy mentioning Scout; author is recorded and Scout wakes.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/posts", map[string]any{"text": "@Scout 8Q2K please inspect the room."})
	if status != http.StatusOK {
		t.Fatalf("bot post: %d %s", status, body)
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
	if len(post.Turns) != 1 || post.Turns[0].MemberName != "Scout 8Q2K" {
		t.Fatalf("post turns = %+v", post.Turns)
	}
	env.tick(t)
	afterTick := env.getGroup(t, room.ID)
	ticks := findPost(afterTick, post.ID)
	if ticks == nil || len(ticks.Turns) != 1 || ticks.Turns[0].Status != groupTurnRunning {
		t.Fatalf("after wake = %+v", ticks)
	}
	wake := host.lastWake()
	if wake.BotID != "bot_scout" || wake.Origin != "group" || wake.OriginRef != post.ID ||
		!strings.Contains(wake.Text, "Yancy (bot)") ||
		!strings.Contains(wake.Text, "please inspect the room") {
		t.Fatalf("wake = %+v", wake)
	}
	scoutSeat := host.seatSession(room.ID, "bot_scout")
	if scoutSeat == nil {
		t.Fatal("scout seat missing")
	}
	host.completeSeat(scoutSeat.ID, "Scout 8Q2K reply under Yancy's post.")
	env.tick(t)
	completed := env.getGroup(t, room.ID)
	replyPost := findPost(completed, post.ID)
	if replyPost == nil || len(replyPost.Turns) != 1 || replyPost.Turns[0].Status != groupTurnCompleted ||
		!strings.Contains(replyPost.Turns[0].ReplyText, "Scout 8Q2K reply") {
		t.Fatalf("scout reply = %+v", replyPost)
	}

	// Owner posts in the same room keep no author.
	ownerPosted := env.post(t, room.ID, "@Scout 8Q2K owner note")
	ownerPost := ownerPosted.Posts[len(ownerPosted.Posts)-1]
	if ownerPost.Author != nil {
		t.Fatalf("owner post has author: %+v", ownerPost.Author)
	}

	// Removing Scout with an active turn is rejected with 409 conflict.
	scoutMember := findMember(completed, "bot_scout")
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodDelete,
		"/v1/bot/groups/"+room.ID+"/members/"+scoutMember.ID, nil)
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrConflict) ||
		!strings.Contains(string(body), "active work; owner approval flow comes in stage 2") {
		t.Fatalf("active turn remove = %d %s", status, body)
	}
	// Finish the owner post's Scout turn, then removal still sees an active worker.
	env.tick(t)
	scoutSeat = host.seatSession(room.ID, "bot_scout")
	host.completeSeat(scoutSeat.ID, "Done.")
	env.tick(t)
	now := time.Now().UTC()
	if err := env.app.store.insertBotDispatch(context.Background(), BotDispatch{
		ID: "wrk_active_guard", BotHostID: host.hostID, BotID: "bot_scout",
		BotChatID: "ses_chat_bot_scout", TargetHostID: host.hostID, RepoID: "repo_1",
		Title: "Active", Prompt: "Work", Status: botDispatchRunning, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodDelete,
		"/v1/bot/groups/"+room.ID+"/members/"+scoutMember.ID, nil)
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrConflict) {
		t.Fatalf("active worker remove = %d %s", status, body)
	}
	// Mark the dispatch stopped and remove succeeds.
	if _, err := env.app.store.db.Exec(`UPDATE bot_dispatches SET status = 'stopped' WHERE id = 'wrk_active_guard'`); err != nil {
		t.Fatal(err)
	}
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodDelete,
		"/v1/bot/groups/"+room.ID+"/members/"+scoutMember.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("remove after work = %d %s", status, body)
	}
	if findMember(decodeGroup(t, body), "bot_scout") != nil {
		t.Fatal("scout still member after remove")
	}

	// Non-members cannot post even when they are supervisors.
	status, body = botCLIHTTP(t, env.server, novaToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/posts", map[string]any{"text": "I am not a member."})
	if status != http.StatusForbidden || !strings.Contains(string(body), "member") {
		t.Fatalf("non-member post = %d %s", status, body)
	}

	// Re-add Scout to test audit entries across every mutation.
	status, body = botCLIHTTP(t, env.server, supervisorToken, http.MethodPost,
		"/v1/bot/groups/"+room.ID+"/members", map[string]any{"botId": "bot_scout"})
	if status != http.StatusOK {
		t.Fatalf("re-add scout: %d %s", status, body)
	}
	entries := fetchAudit(t, env, host.hostID, "bot_yancy")
	actions := make([]string, 0, len(entries))
	for _, entry := range entries {
		actions = append(actions, entry.Action)
	}
	wantActions := map[string]bool{
		"group.create": false, "group.add_member": false, "group.remove_member": false,
		"group.post": false,
	}
	for _, action := range actions {
		if _, ok := wantActions[action]; ok {
			wantActions[action] = true
		}
	}
	for action, seen := range wantActions {
		if !seen {
			t.Fatalf("missing audit action %s in %v", action, actions)
		}
	}
	if entries[0].Action != "group.add_member" || entries[0].TargetGroupID != room.ID {
		t.Fatalf("newest audit entry = %+v", entries[0])
	}
	status, body = adminDo(t, env.server, http.MethodGet,
		"/v1/hosts/"+host.hostID+"/bots/bot_yancy/audit?limit=2", nil)
	if status != http.StatusOK || strings.Count(string(body), `"action"`) != 2 {
		t.Fatalf("audit limit = %d %s", status, body)
	}
	status, body = adminDo(t, env.server, http.MethodGet,
		"/v1/hosts/"+host.hostID+"/bots/bot_yancy/audit?limit=0", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("audit bad limit = %d %s", status, body)
	}
}

func TestBotManagementProviderCeilingInheritsProvider(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_yancy", "Yancy", "Coordinator"))
	createdProvider, err := env.app.providers.Create(context.Background(), ProviderInput{
		Harness: provider.Claude, Name: "Claude provider", BaseURL: "https://example.invalid",
		Model: "claude-sonnet-4-5", APIKey: "sk-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	configureBot(host, "bot_yancy", func(bot *protocol.BotSnapshot) {
		bot.ProviderID = createdProvider.ID
	})
	setBotManage(t, host, "bot_yancy", true, 5, 1)
	token := mintBotCLIToken(t, env, host.hostID, "bot_yancy")
	status, body := botCLIHTTP(t, env.server, token, http.MethodPost, "/v1/bot/bots", map[string]any{
		"name": "Scout", "providerId": createdProvider.ID,
	})
	if status != http.StatusOK {
		t.Fatalf("create with inherited provider: %d %s", status, body)
	}
	scout := decodeTestPublicBot(t, body)
	if scout.ProviderID != createdProvider.ID {
		t.Fatalf("child provider = %+v", scout)
	}
	hc, ok := env.app.hosts.Connection(host.hostID)
	if !ok {
		t.Fatal("host not online")
	}
	hc.mu.Lock()
	_, granted := hc.grants[createdProvider.ID]
	hc.mu.Unlock()
	if !granted {
		t.Fatalf("provider not granted to host: %+v", hc.grants)
	}
}
