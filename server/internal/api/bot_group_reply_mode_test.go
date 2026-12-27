package api

import (
	"net/http"
	"strings"
	"testing"
)

func TestGroupReplyModeCreatePatchAndDefaults(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
		testGroupBot("bot_extra", "Extra", "Helper"),
	)
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	nova := map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"}
	patch := map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"}
	scribe := map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"}

	// Omitting replyMode defaults to the first member so older callers keep working.
	defaulted := env.createRoom(t, roomHost.hostID, "Default room", nova, scribe)
	if defaulted.ReplyMode != (BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_nova"}) {
		t.Fatalf("default replyMode = %+v", defaulted.ReplyMode)
	}

	// Explicit modes persist on snapshots and summaries.
	withPatch := env.createRoomWithReplyMode(t, roomHost.hostID, "Patch room",
		BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_patch"}, nova, patch)
	if withPatch.ReplyMode != (BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_patch"}) {
		t.Fatalf("explicit bot replyMode = %+v", withPatch.ReplyMode)
	}
	allMode := env.createRoomWithReplyMode(t, roomHost.hostID, "All room",
		BotGroupReplyMode{Kind: groupReplyModeAll}, nova, patch)
	if allMode.ReplyMode.Kind != groupReplyModeAll {
		t.Fatalf("all replyMode = %+v", allMode.ReplyMode)
	}
	mentionsMode := env.createRoomWithReplyMode(t, roomHost.hostID, "Mentions room",
		BotGroupReplyMode{Kind: groupReplyModeMentions}, nova, patch)
	if mentionsMode.ReplyMode.Kind != groupReplyModeMentions {
		t.Fatalf("mentions replyMode = %+v", mentionsMode.ReplyMode)
	}

	// Unknown member ids and kinds are rejected with a clear 400.
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/hosts/"+roomHost.hostID+"/groups", map[string]any{
		"name": "Bad replier room", "members": []map[string]string{nova, patch},
		"replyMode": map[string]any{"kind": "bot", "botId": "bot_missing"},
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "replyMode.botId must be a current member") {
		t.Fatalf("unknown replier create = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/hosts/"+roomHost.hostID+"/groups", map[string]any{
		"name": "Bad kind room", "members": []map[string]string{nova, patch},
		"replyMode": map[string]any{"kind": "weird"},
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "replyMode.kind") {
		t.Fatalf("unknown kind create = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/hosts/"+roomHost.hostID+"/groups", map[string]any{
		"name": "Missing bot room", "members": []map[string]string{nova, patch},
		"replyMode": map[string]any{"kind": "bot"},
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "replyMode.botId is required") {
		t.Fatalf("missing replier create = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/hosts/"+roomHost.hostID+"/groups", map[string]any{
		"name": "Non-member room", "members": []map[string]string{nova, patch},
		"replyMode": map[string]any{"kind": "bot", "botId": "bot_extra"},
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "replyMode.botId must be a current member") {
		t.Fatalf("non-member replier create = %d %s", status, body)
	}

	// Summaries include the current reply mode.
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/hosts/"+roomHost.hostID+"/groups", nil)
	if status != http.StatusOK {
		t.Fatalf("summaries: %d %s", status, body)
	}
	summaries := decodeGroups(t, body)
	foundPatch := false
	for _, summary := range summaries {
		if summary.ID == withPatch.ID {
			foundPatch = true
			if summary.ReplyMode != withPatch.ReplyMode {
				t.Fatalf("summary replyMode = %+v", summary.ReplyMode)
			}
		}
	}
	if !foundPatch {
		t.Fatalf("summaries missing room: %+v", summaries)
	}

	// PATCH accepts name only (existing rename), replyMode only, or both.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID,
		map[string]any{"name": "Renamed room"})
	if status != http.StatusOK {
		t.Fatalf("rename only: %d %s", status, body)
	}
	renamed := decodeGroup(t, body)
	if renamed.Name != "Renamed room" || renamed.ReplyMode != withPatch.ReplyMode {
		t.Fatalf("rename only = %+v", renamed)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID,
		map[string]any{"replyMode": map[string]any{"kind": "all"}})
	if status != http.StatusOK {
		t.Fatalf("mode only: %d %s", status, body)
	}
	modeOnly := decodeGroup(t, body)
	if modeOnly.Name != "Renamed room" || modeOnly.ReplyMode.Kind != groupReplyModeAll {
		t.Fatalf("mode only = %+v", modeOnly)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID,
		map[string]any{"name": "Both room", "replyMode": map[string]any{"kind": "bot", "botId": "bot_nova"}})
	if status != http.StatusOK {
		t.Fatalf("both patch: %d %s", status, body)
	}
	both := decodeGroup(t, body)
	if both.Name != "Both room" || both.ReplyMode != (BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_nova"}) {
		t.Fatalf("both patch = %+v", both)
	}

	// PATCH validation rejects non-members, unknown kinds and empty bodies.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID,
		map[string]any{"replyMode": map[string]any{"kind": "bot", "botId": "bot_extra"}})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "replyMode.botId must be a current member") {
		t.Fatalf("non-member replier patch = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID,
		map[string]any{"replyMode": map[string]any{"kind": "nobody"}})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "replyMode.kind") {
		t.Fatalf("bad kind patch = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID, map[string]any{})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "name or replyMode is required") {
		t.Fatalf("empty patch = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+withPatch.ID, map[string]any{"name": "  "})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "name must be 1-120 characters") {
		t.Fatalf("blank rename patch = %d %s", status, body)
	}

	// Rows migrated from v7 keep an empty stored value and decode as mentions.
	if _, err := env.app.store.db.Exec(`UPDATE bot_groups SET reply_mode = '' WHERE id = ?`, mentionsMode.ID); err != nil {
		t.Fatal(err)
	}
	oldRow := env.getGroup(t, mentionsMode.ID)
	if oldRow.ReplyMode.Kind != groupReplyModeMentions {
		t.Fatalf("empty stored replyMode = %+v", oldRow.ReplyMode)
	}
}

func TestGroupReplyModeFanOutUnaskedAndFallbacks(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	nova := map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"}
	patch := map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"}

	// Default replier: an unaddressed post wakes only the first member.
	snap := env.createRoom(t, roomHost.hostID, "Default fan-out", nova, patch)
	groupID := snap.ID
	if snap.ReplyMode != (BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_nova"}) {
		t.Fatalf("replyMode = %+v", snap.ReplyMode)
	}
	beforeWake := roomHost.wakeCount()
	posted := env.post(t, groupID, "status update")
	post := posted.Posts[0]
	if len(post.Turns) != 1 || post.Turns[0].MemberName != "Nova" ||
		post.Turns[0].TriggerKind != groupTriggerDefaultReplier || post.Unasked {
		t.Fatalf("default replier post = %+v turns=%+v", post, post.Turns)
	}
	env.tick(t)
	if roomHost.wakeCount() != beforeWake+1 {
		t.Fatalf("wake delta = %d", roomHost.wakeCount()-beforeWake)
	}
	wake := roomHost.lastWake()
	if wake.BotID != "bot_nova" || !strings.Contains(wake.Text, "default replier") ||
		!strings.Contains(wake.Text, "owner's post") {
		t.Fatalf("default replier wake = %+v", wake)
	}
	// The default replier hands off with @mentions like any other member.
	if seat := roomHost.seatSession(groupID, "bot_nova"); seat != nil {
		roomHost.completeSeat(seat.ID, "Noted. @Patch please check.")
		env.tick(t)
	}
	afterHandoff := env.getGroup(t, groupID)
	firstPost := findPost(afterHandoff, post.ID)
	if firstPost == nil || len(firstPost.Turns) != 2 || !firstPost.Turns[1].Handoff ||
		firstPost.Turns[1].MemberName != "Patch" || firstPost.Turns[1].TriggerKind != "handoff" {
		t.Fatalf("default replier hand-off = %+v", firstPost)
	}

	// Explicit mentions and @everyone override the mode.
	mentioned := env.post(t, groupID, "@Patch check this")
	mentionPost := mentioned.Posts[len(mentioned.Posts)-1]
	if len(mentionPost.Turns) != 1 || mentionPost.Turns[0].MemberName != "Patch" ||
		mentionPost.Turns[0].TriggerKind != groupTriggerMention || mentionPost.Unasked {
		t.Fatalf("explicit mention post = %+v", mentionPost)
	}
	everyone := env.post(t, groupID, "@everyone sync up")
	everyonePost := everyone.Posts[len(everyone.Posts)-1]
	if len(everyonePost.Turns) != 2 || everyonePost.Unasked {
		t.Fatalf("@everyone post = %+v", everyonePost)
	}
	for _, turn := range everyonePost.Turns {
		if turn.TriggerKind != groupTriggerEveryone {
			t.Fatalf("@everyone trigger = %+v", turn)
		}
	}

	// "All bots" sends unaddressed posts to every active member.
	status, body := groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+groupID,
		map[string]any{"replyMode": map[string]any{"kind": "all"}})
	if status != http.StatusOK {
		t.Fatalf("set all: %d %s", status, body)
	}
	all := env.post(t, groupID, "broadcast update")
	allPost := all.Posts[len(all.Posts)-1]
	if len(allPost.Turns) != 2 || allPost.Unasked {
		t.Fatalf("all bots post = %+v", allPost)
	}
	for _, turn := range allPost.Turns {
		if turn.TriggerKind != groupTriggerAll {
			t.Fatalf("all trigger = %+v", turn)
		}
	}
	// An explicit mention still narrows an "all bots" post to that member.
	allMentioned := env.post(t, groupID, "@Patch only you")
	allMentionedPost := allMentioned.Posts[len(allMentioned.Posts)-1]
	if len(allMentionedPost.Turns) != 1 || allMentionedPost.Turns[0].MemberName != "Patch" ||
		allMentionedPost.Turns[0].TriggerKind != groupTriggerMention {
		t.Fatalf("all-mode explicit mention post = %+v", allMentionedPost)
	}
	allEveryone := env.post(t, groupID, "@everyone all at once")
	allEveryonePost := allEveryone.Posts[len(allEveryone.Posts)-1]
	if len(allEveryonePost.Turns) != 2 {
		t.Fatalf("all-mode @everyone post = %+v", allEveryonePost)
	}
	for _, turn := range allEveryonePost.Turns {
		if turn.TriggerKind != groupTriggerEveryone {
			t.Fatalf("all-mode @everyone trigger = %+v", turn)
		}
	}

	// "Only when mentioned" leaves an unaddressed post persisted but unasked.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+groupID,
		map[string]any{"replyMode": map[string]any{"kind": "mentions"}})
	if status != http.StatusOK {
		t.Fatalf("set mentions: %d %s", status, body)
	}
	beforeQuiet := env.getGroup(t, groupID)
	quiet := env.post(t, groupID, "nobody asked")
	quietPost := quiet.Posts[len(quiet.Posts)-1]
	if len(quietPost.Turns) != 0 || !quietPost.Unasked {
		t.Fatalf("mentions post = %+v", quietPost)
	}
	if len(quiet.Posts) != len(beforeQuiet.Posts)+1 {
		t.Fatalf("unasked post was not persisted: %d -> %d", len(beforeQuiet.Posts), len(quiet.Posts))
	}
	// Mentions and @everyone still work in mentions mode.
	explicit := env.post(t, groupID, "@Nova ping")
	explicitPost := explicit.Posts[len(explicit.Posts)-1]
	if len(explicitPost.Turns) != 1 || explicitPost.Turns[0].MemberName != "Nova" || explicitPost.Unasked {
		t.Fatalf("mentions-mode explicit post = %+v", explicitPost)
	}
	broadcast := env.post(t, groupID, "@everyone everyone")
	if got := len(broadcast.Posts[len(broadcast.Posts)-1].Turns); got != 2 {
		t.Fatalf("@everyone in mentions mode turns = %d", got)
	}

	// A new post still clears the stopped state, even when it asks nobody.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/stop", nil)
	if status != http.StatusOK {
		t.Fatalf("stop: %d %s", status, body)
	}
	resumed := env.post(t, groupID, "quiet after stop")
	if resumed.Stopped {
		t.Fatal("unasked post did not resume the room")
	}
	if last := resumed.Posts[len(resumed.Posts)-1]; len(last.Turns) != 0 || !last.Unasked {
		t.Fatalf("unasked post after stop = %+v", last)
	}

	// Removing the default replier falls back to mentions-only.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+groupID,
		map[string]any{"replyMode": map[string]any{"kind": "bot", "botId": "bot_patch"}})
	if status != http.StatusOK {
		t.Fatalf("set patch replier: %d %s", status, body)
	}
	patchMember := findMember(env.getGroup(t, groupID), "bot_patch")
	if patchMember == nil {
		t.Fatal("missing Patch member")
	}
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID+"/members/"+patchMember.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("remove replier: %d %s", status, body)
	}
	afterRemove := decodeGroup(t, body)
	if afterRemove.ReplyMode.Kind != groupReplyModeMentions {
		t.Fatalf("replyMode after removing replier = %+v", afterRemove.ReplyMode)
	}
	afterRemovePost := env.post(t, groupID, "after removing coordinator")
	if last := afterRemovePost.Posts[len(afterRemovePost.Posts)-1]; len(last.Turns) != 0 || !last.Unasked {
		t.Fatalf("post after replier removal = %+v", last)
	}

	// Deleting the default replier's bot also falls back to mentions-only.
	botRoom := env.createRoomWithReplyMode(t, roomHost.hostID, "Bot delete room",
		BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_patch"}, nova, patch)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/hosts/"+roomHost.hostID+"/bots/bot_patch", nil)
	if status != http.StatusOK {
		t.Fatalf("delete replier bot: %d %s", status, body)
	}
	afterDelete := env.getGroup(t, botRoom.ID)
	if afterDelete.ReplyMode.Kind != groupReplyModeMentions {
		t.Fatalf("replyMode after deleting replier bot = %+v", afterDelete.ReplyMode)
	}
	if len(afterDelete.Members) != 1 || afterDelete.Members[0].BotID != "bot_nova" {
		t.Fatalf("members after replier bot delete = %+v", afterDelete.Members)
	}
}
