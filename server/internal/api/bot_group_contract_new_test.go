package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func postTurn(t *testing.T, snap BotGroupSnapshot, postID, memberID string) *BotGroupTurnSnapshot {
	t.Helper()
	post := findPost(snap, postID)
	if post == nil {
		t.Fatalf("post %s missing", postID)
	}
	for index := range post.Turns {
		if post.Turns[index].MemberID == memberID {
			return &post.Turns[index]
		}
	}
	t.Fatalf("turn for member %s under %s missing: %+v", memberID, postID, post.Turns)
	return nil
}

func TestGroupRevisionBumpsAndRejectsStalePatch(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Revision room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	if snap.Revision != 1 {
		t.Fatalf("initial revision = %d, want 1", snap.Revision)
	}
	status, body := groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+snap.ID,
		map[string]any{"name": "Renamed room", "expectedRevision": 1})
	if status != http.StatusOK {
		t.Fatalf("patch: %d %s", status, body)
	}
	patched := decodeGroup(t, body)
	if patched.Revision != 2 || patched.Name != "Renamed room" {
		t.Fatalf("patched = %+v", patched)
	}
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+snap.ID,
		map[string]any{"name": "Stale rename", "expectedRevision": 1})
	if status != http.StatusConflict {
		t.Fatalf("stale patch = %d %s", status, body)
	}
	// Reply mode and stop/resume mutations advance the revision too.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+snap.ID,
		map[string]any{"replyMode": map[string]any{"kind": "mentions"}})
	if status != http.StatusOK {
		t.Fatalf("reply mode patch: %d %s", status, body)
	}
	if rev := decodeGroup(t, body).Revision; rev != 3 {
		t.Fatalf("revision after reply mode = %d, want 3", rev)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/stop", nil)
	if status != http.StatusOK {
		t.Fatalf("stop: %d %s", status, body)
	}
	if rev := decodeGroup(t, body).Revision; rev != 4 {
		t.Fatalf("revision after stop = %d, want 4", rev)
	}
	list, err := env.app.store.getBotGroup(t.Context(), snap.ID)
	if err != nil || list.Revision != 4 {
		t.Fatalf("stored revision = %+v, %v", list, err)
	}
}

func TestGroupTurnBindsSeatSessionAndFreezesJournal(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, host.hostID, "Projection room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
	)
	posted := env.post(t, snap.ID, "@Nova explain the plan")
	postID := posted.Posts[0].ID
	env.tick(t)
	seat := host.seatSession(snap.ID, "bot_nova")
	if seat == nil || seat.TurnID == "" {
		t.Fatalf("seat turn not started: %+v", seat)
	}
	running := postTurn(t, env.getGroup(t, snap.ID), postID, findMember(snap, "bot_nova").ID)
	if running.Status != groupTurnRunning || running.SessionID != seat.ID ||
		running.OperationID != seat.TurnID || running.HostTurnID != seat.TurnID {
		t.Fatalf("running turn binding = %+v seat=%+v", running, seat)
	}
	reasoning, _ := json.Marshal(map[string]any{"text": "checking the plan", "durationMs": 1200})
	host.setSeatItems(seat.ID, protocol.ChatItemSnapshot{
		Ordinal: 2, TurnID: seat.TurnID, Kind: "reasoning.completed", Payload: reasoning,
	})
	host.completeSeat(seat.ID, "The plan is ready.")
	env.tick(t)
	done := postTurn(t, env.getGroup(t, snap.ID), postID, findMember(snap, "bot_nova").ID)
	if done.Status != groupTurnCompleted || done.Outcome != "completed" || done.DurationMs <= 0 {
		t.Fatalf("completed turn = %+v", done)
	}
	doneRows := env.turnRows(t, snap.ID, done.ID)
	if doneRows == nil || doneRows.Turn == nil || doneRows.Turn.TurnID != seat.TurnID {
		t.Fatalf("frozen = %+v", doneRows)
	}
	kinds := make(map[string]bool)
	for _, item := range doneRows.Items {
		kinds[item.Kind] = true
	}
	if !kinds["reasoning.completed"] || !kinds["message.completed"] {
		t.Fatalf("frozen items = %+v", doneRows.Items)
	}

	// Removing the member keeps the former seat as read-only history and the
	// turn remains readable with its frozen journal.
	member := findMember(snap, "bot_nova")
	status, body := groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID+"/members/"+member.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("remove member: %d %s", status, body)
	}
	afterRemove := decodeGroup(t, body)
	removedTurn := postTurn(t, afterRemove, postID, member.ID)
	removedRows := env.turnRows(t, snap.ID, removedTurn.ID)
	if !removedTurn.MemberRemoved || removedRows == nil || len(removedRows.Items) < 2 {
		t.Fatalf("turn after removal = %+v rows=%+v", removedTurn, removedRows)
	}
	if host.seatSessionByID(seat.ID) == nil {
		t.Fatal("former seat session was deleted despite KeepHistory")
	}
	if len(host.closeCalls) == 0 || !host.closeCalls[len(host.closeCalls)-1].KeepHistory {
		t.Fatalf("close calls = %+v", host.closeCalls)
	}

	// Re-adding creates a fresh seat and keeps the old seat as history.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/members",
		map[string]any{"hostId": host.hostID, "botId": "bot_nova"})
	if status != http.StatusOK {
		t.Fatalf("re-add member: %d %s", status, body)
	}
	readded := decodeGroup(t, body)
	newMember := findMember(readded, "bot_nova")
	if newMember == nil || newMember.ID == member.ID || newMember.SessionID == "" || newMember.SessionID == seat.ID {
		t.Fatalf("re-added member = %+v (old seat %s)", newMember, seat.ID)
	}
	if host.seatSessionByID(seat.ID) == nil {
		t.Fatal("old seat disappeared after re-add")
	}
	// The old post keeps the old writer attribution and frozen journal.
	oldTurn := postTurn(t, readded, postID, member.ID)
	oldRows := env.turnRows(t, snap.ID, oldTurn.ID)
	if oldRows == nil || oldTurn.SessionID != seat.ID {
		t.Fatalf("old turn after re-add = %+v rows=%+v", oldTurn, oldRows)
	}
}

func TestGroupQueueSteerPauseResumeDeleteAndEdit(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Queue room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")

	first := env.post(t, snap.ID, "@Nova first")
	firstPost := first.Posts[0].ID
	env.tick(t)
	seat := host.seatSession(snap.ID, "bot_nova")
	if seat == nil || seat.TurnState != "streaming" {
		t.Fatalf("seat not running: %+v", seat)
	}
	second := env.post(t, snap.ID, "@Nova second")
	secondPost := second.Posts[len(second.Posts)-1].ID
	env.tick(t)
	queued := postTurn(t, env.getGroup(t, snap.ID), secondPost, member.ID)
	if queued.Status != groupTurnQueued || queued.OperationID != "" {
		t.Fatalf("queued turn = %+v", queued)
	}

	// Send now is refused while the member is busy; the turn stays queued.
	status, body := groupHTTP(t, env, http.MethodPost,
		"/v1/groups/"+snap.ID+"/turns/"+queued.ID+"/send-now", nil)
	if status != http.StatusConflict {
		t.Fatalf("send-now busy = %d %s", status, body)
	}
	if got := postTurn(t, env.getGroup(t, snap.ID), secondPost, member.ID); got.Status != groupTurnQueued {
		t.Fatalf("busy send-now changed turn = %+v", got)
	}

	// Steer injects the queued text into the real seat turn and clears the card.
	status, body = groupHTTP(t, env, http.MethodPost,
		"/v1/groups/"+snap.ID+"/turns/"+queued.ID+"/steer", nil)
	if status != http.StatusOK {
		t.Fatalf("steer: %d %s", status, body)
	}
	if len(seat.SteerCalls) != 1 || seat.SteerCalls[0].Text != "@Nova second" {
		t.Fatalf("steer calls = %+v", seat.SteerCalls)
	}
	steered := postTurn(t, decodeGroup(t, body), secondPost, member.ID)
	if steered.Status != groupTurnCompleted || steered.Outcome != "steered" ||
		steered.SteeredInto == "" || steered.QueueText != "" {
		t.Fatalf("steered turn = %+v", steered)
	}
	if active := postTurn(t, env.getGroup(t, snap.ID), firstPost, member.ID); active.Status != groupTurnRunning {
		t.Fatalf("active turn changed by steer: %+v", active)
	}

	// Queue Edit keeps the owner post intact and uses the edited text on delivery.
	host.completeSeat(seat.ID, "first reply")
	env.tick(t)
	edited := env.post(t, snap.ID, "@Nova original text")
	editedPost := edited.Posts[len(edited.Posts)-1].ID
	// Make Nova busy again with a new request under another post so the edit
	// enters the queue.
	busyPost := env.post(t, snap.ID, "@Nova busy work")
	busyPostID := busyPost.Posts[len(busyPost.Posts)-1].ID
	env.tick(t)
	// Delivery order: edited (queued first) will run, busyPost queued behind it.
	editedTurn := postTurn(t, env.getGroup(t, snap.ID), editedPost, member.ID)
	if editedTurn.Status != groupTurnRunning {
		t.Fatalf("edited turn should run first, got %+v", editedTurn)
	}
	status, body = groupHTTP(t, env, http.MethodPatch,
		"/v1/groups/"+snap.ID+"/turns/"+editedTurn.ID+"/queue", map[string]any{"text": "x"})
	if status != http.StatusBadRequest {
		t.Fatalf("edit running turn = %d %s", status, body)
	}
	// Stop to pause the queue, edit and delete the queued busyPost turn.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/stop",
		map[string]any{"memberId": member.ID})
	if status != http.StatusOK {
		t.Fatalf("stop member: %d %s", status, body)
	}
	stopped := decodeGroup(t, body)
	if got := postTurn(t, stopped, editedPost, member.ID); got.Status != groupTurnCancelled || got.Outcome != "stopped" {
		t.Fatalf("stopped active turn = %+v", got)
	}
	paused := postTurn(t, stopped, busyPostID, member.ID)
	if paused.Status != groupTurnQueued || !paused.Paused {
		t.Fatalf("paused queued turn = %+v", paused)
	}
	status, body = groupHTTP(t, env, http.MethodPatch,
		"/v1/groups/"+snap.ID+"/turns/"+paused.ID+"/queue", map[string]any{"text": "@Nova edited work"})
	if status != http.StatusOK {
		t.Fatalf("edit queued: %d %s", status, body)
	}
	editedSnap := decodeGroup(t, body)
	if findPost(editedSnap, busyPostID).Text != "@Nova busy work" ||
		postTurn(t, editedSnap, busyPostID, member.ID).QueueText != "@Nova edited work" {
		t.Fatalf("edit changed owner post or missed queue text: %+v", findPost(editedSnap, busyPostID))
	}
	status, body = groupHTTP(t, env, http.MethodDelete,
		"/v1/groups/"+snap.ID+"/turns/"+paused.ID+"/queue", nil)
	if status != http.StatusOK {
		t.Fatalf("delete queued: %d %s", status, body)
	}
	deleted := postTurn(t, decodeGroup(t, body), busyPostID, member.ID)
	if deleted.Status != groupTurnCancelled || !deleted.QueueRemoved || deleted.Outcome != "removed_queue" {
		t.Fatalf("deleted queued turn = %+v", deleted)
	}
	// Owner post stays after queue delete.
	if findPost(decodeGroup(t, body), busyPostID).Text != "@Nova busy work" {
		t.Fatal("queue delete removed the owner post text")
	}
}

func TestGroupSendNowPausedAndResume(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Resume room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")
	env.post(t, snap.ID, "@Nova first")
	env.tick(t)
	queued := env.post(t, snap.ID, "@Nova queued work")
	queuedPost := queued.Posts[len(queued.Posts)-1].ID
	env.tick(t)
	turn := postTurn(t, env.getGroup(t, snap.ID), queuedPost, member.ID)
	if turn.Status != groupTurnQueued {
		t.Fatalf("queued = %+v", turn)
	}
	// Stop pauses the queue; resume delivers it without dropping the message.
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/stop", nil)
	if status != http.StatusOK {
		t.Fatalf("stop: %d %s", status, body)
	}
	if got := postTurn(t, decodeGroup(t, body), queuedPost, member.ID); got.Status != groupTurnQueued || !got.Paused {
		t.Fatalf("paused turn = %+v", got)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/queue/resume",
		map[string]any{"memberId": member.ID})
	if status != http.StatusOK {
		t.Fatalf("resume: %d %s", status, body)
	}
	resumed := decodeGroup(t, body)
	if resumed.Stopped {
		t.Fatalf("resume kept room stopped: %+v", resumed)
	}
	if got := postTurn(t, resumed, queuedPost, member.ID); got.Status != groupTurnRunning || got.Paused {
		t.Fatalf("resumed turn = %+v", got)
	}
	// A second queued message can be sent now while idle without touching the
	// first one's delivery.
	host.completeSeat(host.seatSession(snap.ID, "bot_nova").ID, "done")
	env.tick(t)
	third := env.post(t, snap.ID, "@Nova third")
	thirdPost := third.Posts[len(third.Posts)-1].ID
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/stop",
		map[string]any{"memberId": member.ID})
	if status != http.StatusOK {
		t.Fatalf("stop second: %d %s", status, body)
	}
	// The post above actually started (member was idle) then was stopped; post
	// a new queued message while offline-ish busy is not possible, so verify
	// send-now on a paused queued turn by creating one behind a blocked host.
	host.busyReasons[host.seatSession(snap.ID, "bot_nova").ID] = "busy"
	fourth := env.post(t, snap.ID, "@Nova fourth")
	fourthPost := fourth.Posts[len(fourth.Posts)-1].ID
	env.tick(t)
	_ = thirdPost
	pausedFourth := postTurn(t, env.getGroup(t, snap.ID), fourthPost, member.ID)
	if pausedFourth.Status != groupTurnQueued {
		t.Fatalf("fourth turn = %+v", pausedFourth)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/stop",
		map[string]any{"memberId": member.ID})
	if status != http.StatusOK {
		t.Fatalf("stop before send-now: %d %s", status, body)
	}
	delete(host.busyReasons, host.seatSession(snap.ID, "bot_nova").ID)
	status, body = groupHTTP(t, env, http.MethodPost,
		"/v1/groups/"+snap.ID+"/turns/"+pausedFourth.ID+"/send-now", nil)
	if status != http.StatusOK {
		t.Fatalf("send-now paused: %d %s", status, body)
	}
	sent := postTurn(t, decodeGroup(t, body), fourthPost, member.ID)
	if sent.Status != groupTurnRunning || sent.Paused || sent.Outcome != "" {
		t.Fatalf("send-now turn = %+v", sent)
	}
}

func TestGroupCompactCommandAudienceAndPrompt(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoomWithReplyMode(t, host.hostID, "Compact room",
		map[string]any{"kind": "mentions"},
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
	)
	// Bare /compact with mentions-only reaches nobody: rejected with a clear error.
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/posts",
		map[string]any{"text": "/compact"})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "Mention a bot to compact") {
		t.Fatalf("bare compact = %d %s", status, body)
	}
	// Leading mentions before the command address only those members.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/posts",
		map[string]any{"text": "@Nova, /compact keep what @Patch said"})
	if status != http.StatusOK {
		t.Fatalf("compact post: %d %s", status, body)
	}
	compact := decodeGroup(t, body)
	compactPost := compact.Posts[len(compact.Posts)-1]
	if compactPost.Command == nil || compactPost.Command.Name != "compact" ||
		compactPost.Command.Instructions != "keep what @Patch said" {
		t.Fatalf("compact post = %+v", compactPost)
	}
	if len(compactPost.Turns) != 1 || compactPost.Turns[0].MemberName != "Nova" {
		t.Fatalf("compact audience = %+v", compactPost.Turns)
	}
	env.tick(t)
	wake := host.lastWake()
	if wake.Text != "/compact keep what @Patch said" {
		t.Fatalf("compact prompt read room history or lost instructions: %q", wake.Text)
	}
	if strings.Contains(wake.Text, "Post from the owner") || strings.Contains(wake.Text, "group room") {
		t.Fatalf("compact prompt included room preamble: %q", wake.Text)
	}
	// @everyone before /compact addresses every member.
	everyone := env.post(t, snap.ID, "@everyone /compact")
	everyonePost := everyone.Posts[len(everyone.Posts)-1]
	if everyonePost.Command == nil || len(everyonePost.Turns) != 2 {
		t.Fatalf("@everyone compact = %+v", everyonePost)
	}
	// Default replier applies when no leading mention is given.
	env2 := newGroupTestEnv(t)
	host2 := env2.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	room2 := env2.createRoomWithReplyMode(t, host2.hostID, "Default compact",
		map[string]any{"kind": "bot", "botId": "bot_nova"},
		map[string]string{"hostId": host2.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host2.hostID, "botId": "bot_patch"},
	)
	posted := env2.post(t, room2.ID, "/compact focus on tests")
	last := posted.Posts[len(posted.Posts)-1]
	if last.Command == nil || len(last.Turns) != 1 || last.Turns[0].MemberName != "Nova" {
		t.Fatalf("default compact = %+v", last)
	}
}

func TestGroupCompactCommandParsing(t *testing.T) {
	members := []BotGroupMember{
		{ID: "m1", Name: "Scout"},
		{ID: "m2", Name: "Sage Bot"},
	}
	valid := []struct {
		text         string
		members      int
		everyone     bool
		instructions string
	}{
		{"/compact", 0, false, ""},
		{"@Scout /compact", 1, false, ""},
		{"@Scout, @Sage Bot: /compact", 2, false, ""},
		{"@everyone /compact", 0, true, ""},
		{"@Scout\uFF0C/compact", 1, false, ""},
		{"@Scout\n@Sage Bot /compact", 2, false, ""},
		{"@Scout\n    \n/compact", 1, false, ""},
		{"/compact @Scout", 0, false, "@Scout"},
		{"@Scout /compact keep the dates\nand the names", 1, false, "keep the dates\nand the names"},
		{"/compact keep what @Scout said", 0, false, "keep what @Scout said"},
		{"/compact /compact", 0, false, "/compact"},
	}
	for _, tc := range valid {
		got := parseGroupCompactCommand(tc.text, members, true, false)
		if got == nil {
			t.Fatalf("expected compact for %q", tc.text)
		}
		if len(got.Members) != tc.members || got.Everyone != tc.everyone ||
			got.Command.Instructions != tc.instructions {
			t.Fatalf("parse %q = %+v", tc.text, got)
		}
	}
	invalid := []string{
		"Please run /compact when you can",
		"@Scout what does /compact do?",
		"`/compact`",
		"@Scout `/compact`",
		"```\n/compact\n```",
		"@Scout\n\n    /compact",
		"@Scout\n\n\t/compact",
		"@Scout\n\n    , /compact",
		"\"example\" @Scout /compact",
		"`example` @Scout /compact",
		"> /compact",
		"/compact/notes.md",
		"/compacted",
		"/clear /compact",
		"@Nobody /compact",
		"? /compact or /clear @Sage Bot",
	}
	for _, text := range invalid {
		if got := parseGroupCompactCommand(text, members, true, false); got != nil {
			t.Fatalf("expected no compact for %q: %+v", text, got)
		}
	}
	if got := parseGroupCompactCommand("@Scout /compact", members, true, true); got != nil {
		t.Fatalf("attachments should not parse as compact: %+v", got)
	}
}

func TestGroupRoomContextIsBoundedQuotedAndExcludesCommands(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, host.hostID, "Context room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
	)
	// Owner post to Patch; Patch answers.
	env.post(t, snap.ID, "@Patch first question")
	env.tick(t)
	patchSeat := host.seatSession(snap.ID, "bot_patch")
	host.completeSeat(patchSeat.ID, "Patch answer one")
	env.tick(t)

	// A command post must stay out of room history.
	commandPost := env.post(t, snap.ID, "@Patch /compact")
	_ = commandPost
	env.tick(t)
	if seat := host.seatSession(snap.ID, "bot_patch"); seat.TurnState == "streaming" {
		host.completeSeat(seat.ID, "")
		env.tick(t)
	}

	// Nova has not replied yet: its prompt quotes the owner post + Patch reply.
	env.post(t, snap.ID, "@Nova summarize")
	env.tick(t)
	novaWake := host.lastWake()
	if novaWake.ChatID == "" || !strings.Contains(novaWake.Text, "Quoted room history since your last reply") ||
		!strings.Contains(novaWake.Text, "<quoted_room_history>") {
		t.Fatalf("nova prompt missing room context:\n%s", novaWake.Text)
	}
	if !strings.Contains(novaWake.Text, "Patch answer one") || !strings.Contains(novaWake.Text, `"author":"owner"`) {
		t.Fatalf("nova prompt missing attributed history:\n%s", novaWake.Text)
	}
	if strings.Contains(novaWake.Text, "/compact") {
		t.Fatalf("command post leaked into room context:\n%s", novaWake.Text)
	}
	// Once Nova replies, a later prompt starts after that reply and does not
	// re-quote the old Patch answer.
	novaSeat := host.seatSession(snap.ID, "bot_nova")
	host.completeSeat(novaSeat.ID, "Nova done")
	env.tick(t)
	// Budget: an oversized newer message trims the oldest quoted lines but
	// keeps the quoted block at most 24k bytes.
	longText := strings.Repeat("x", groupPromptContextMax+2000)
	env.post(t, snap.ID, "@Patch old short line")
	env.tick(t)
	env.post(t, snap.ID, "@Patch long message "+longText)
	env.tick(t)
	env.post(t, snap.ID, "@Nova budget check")
	env.tick(t)
	followWake := host.lastWake()
	if strings.Contains(followWake.Text, "Patch answer one") {
		t.Fatalf("context did not advance past Nova reply:\n%s", followWake.Text)
	}
	start := strings.Index(followWake.Text, "<quoted_room_history>\n")
	end := strings.Index(followWake.Text, "\n</quoted_room_history>")
	if start < 0 || end < start {
		t.Fatalf("quoted block missing:\n%s", followWake.Text)
	}
	quoted := followWake.Text[start+len("<quoted_room_history>\n") : end]
	if len(quoted) > groupPromptContextMax {
		t.Fatalf("quoted room history = %d bytes, want <= %d", len(quoted), groupPromptContextMax)
	}
	if strings.Contains(quoted, "old short line") {
		t.Fatalf("oldest line was not trimmed from quoted history")
	}
}

func TestGroupHandoffDedupAndStopCutoff(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
		testGroupBot("bot_scout", "Scout", "Scout"),
	)
	snap := env.createRoom(t, host.hostID, "Handoff room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
		map[string]string{"hostId": host.hostID, "botId": "bot_scout"},
	)
	posted := env.post(t, snap.ID, "@Nova coordinate")
	postID := posted.Posts[0].ID
	env.tick(t)
	novaSeat := host.seatSession(snap.ID, "bot_nova")
	host.completeSeat(novaSeat.ID, "Looked into it. @Patch please verify.")
	env.tick(t)
	post := findPost(env.getGroup(t, snap.ID), postID)
	if len(post.Turns) != 2 {
		t.Fatalf("handoff turns = %+v", post.Turns)
	}
	handoff := post.Turns[1]
	if handoff.MemberName != "Patch" || !handoff.Handoff || handoff.ParentTurnID != post.Turns[0].ID {
		t.Fatalf("handoff turn = %+v", handoff)
	}
	// The handoff target prompt includes the naming reply and room history.
	env.tick(t)
	patchWake := host.lastWake()
	if patchWake.ChatID == "" || !strings.Contains(patchWake.Text, "hand-off from Nova") ||
		!strings.Contains(patchWake.Text, "Looked into it") {
		t.Fatalf("handoff prompt = %q", patchWake.Text)
	}
	// Stop cutoff blocks a new handoff from an old root: Patch replies with
	// @Scout after Nova was stopped.
	patchSeat := host.seatSession(snap.ID, "bot_patch")
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/stop",
		map[string]any{"memberId": findMember(snap, "bot_nova").ID})
	if status != http.StatusOK {
		t.Fatalf("stop nova: %d %s", status, body)
	}
	// Nova is the one who would hand off; Patch mentioning Scout is still
	// allowed for Patch (Patch was not stopped). Instead verify Nova's active
	// queued handoffs are not created after Nova stop by stopping before
	// completion.
	_ = patchSeat
	env2 := newGroupTestEnv(t)
	host2 := env2.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	room2 := env2.createRoom(t, host2.hostID, "Handoff stop room",
		map[string]string{"hostId": host2.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host2.hostID, "botId": "bot_patch"},
	)
	first2 := env2.post(t, room2.ID, "@Nova coordinate")
	firstPost2 := first2.Posts[0].ID
	env2.tick(t)
	status, body = groupHTTP(t, env2, http.MethodPost, "/v1/groups/"+room2.ID+"/stop",
		map[string]any{"memberId": findMember(room2, "bot_nova").ID})
	if status != http.StatusOK {
		t.Fatalf("stop nova2: %d %s", status, body)
	}
	host2.completeSeat(host2.seatSession(room2.ID, "bot_nova").ID, "@Patch should not wake")
	env2.tick(t)
	stoppedPost := findPost(env2.getGroup(t, room2.ID), firstPost2)
	if len(stoppedPost.Turns) != 1 {
		t.Fatalf("handoff created after stop: %+v", stoppedPost.Turns)
	}
	// New post under a sequence past the stop cutoff runs normally.
	resumed := env2.post(t, room2.ID, "@Patch please pick this up")
	resumePost := resumed.Posts[len(resumed.Posts)-1].ID
	env2.tick(t)
	if got := postTurn(t, env2.getGroup(t, room2.ID), resumePost, findMember(room2, "bot_patch").ID); got.Status != groupTurnRunning {
		t.Fatalf("new post after stop = %+v", got)
	}
}

func TestGroupHandoffDoesNotWakeActiveTargetOrReserveTwice(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, host.hostID, "Dedup room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
	)
	// Patch is already active in this post.
	posted := env.post(t, snap.ID, "@Nova and @Patch start")
	postID := posted.Posts[0].ID
	env.tick(t)
	// Both running; complete Nova mentioning Patch, who already has an active turn.
	host.completeSeat(host.seatSession(snap.ID, "bot_nova").ID, "@Patch join me")
	env.tick(t)
	post := findPost(env.getGroup(t, snap.ID), postID)
	countPatch := 0
	for _, turn := range post.Turns {
		if turn.MemberName == "Patch" {
			countPatch++
		}
	}
	if countPatch != 1 {
		t.Fatalf("Patch woke twice in the same post: %+v", post.Turns)
	}
	// The durable handed_off reserve prevents a replay from waking anyone.
	stored, err := env.app.store.getBotGroupTurn(t.Context(), post.Turns[0].ID)
	if err != nil || !strings.Contains(stored.HandedOffJSON, findMember(snap, "bot_patch").ID) {
		t.Fatalf("handed off reserve = %q, %v", stored.HandedOffJSON, err)
	}
}

func TestGroupApprovalMultipleMembersAndReceipts(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, host.hostID, "Approval room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
	)
	posted := env.post(t, snap.ID, "@Nova and @Patch need approval")
	postID := posted.Posts[0].ID
	env.tick(t)
	novaSeat := host.seatSession(snap.ID, "bot_nova")
	patchSeat := host.seatSession(snap.ID, "bot_patch")
	host.setSeatRequest(novaSeat.ID, "req_nova", "question",
		map[string]any{"question": "Which channel?", "options": []string{"Stable", "Beta"}})
	host.setSeatRequest(patchSeat.ID, "req_patch", "permission",
		map[string]any{"tool": "Bash", "title": "Run release?", "command": "pnpm build"})
	env.tick(t)
	got := env.getGroup(t, snap.ID)
	if len(got.PendingRequests) != 2 {
		t.Fatalf("pending requests = %+v", got.PendingRequests)
	}
	for _, pending := range got.PendingRequests {
		if pending.SessionID == "" {
			t.Fatalf("pending request missing seat session: %+v", pending)
		}
	}
	status, body := groupHTTP(t, env, http.MethodPost,
		"/v1/groups/"+snap.ID+"/requests/req_patch/respond", map[string]any{"decision": "always"})
	if status != http.StatusOK {
		t.Fatalf("respond: %d %s", status, body)
	}
	after := decodeGroup(t, body)
	if len(after.PendingRequests) != 1 || after.PendingRequests[0].Request.RequestID != "req_nova" {
		t.Fatalf("pending after one answer = %+v", after.PendingRequests)
	}
	receipts := findPost(after, postID).Receipts
	if len(receipts) != 1 || receipts[0].Decision != "Allow for session" || receipts[0].MemberName != "Patch" {
		t.Fatalf("receipts = %+v", receipts)
	}
	// The answered turn resumes running in the seat snapshot.
	for _, turn := range findPost(after, postID).Turns {
		if turn.MemberName == "Patch" && turn.Status != groupTurnRunning {
			t.Fatalf("patch turn after answer = %+v", turn)
		}
	}
	// A second answer to the same request is rejected; the other request stays.
	status, _ = groupHTTP(t, env, http.MethodPost,
		"/v1/groups/"+snap.ID+"/requests/req_patch/respond", map[string]any{"decision": "deny"})
	if status != http.StatusConflict {
		t.Fatalf("repeat respond status = %d", status)
	}
}
