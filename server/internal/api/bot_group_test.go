package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/botavatar"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestGroupRoomLifecycleAndMembership(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
		testGroupBot("bot_dup", "nova", "Duplicate"),
	)
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))

	// Creating a room with members from another host only is rejected.
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/hosts/"+roomHost.hostID+"/groups", map[string]any{
		"name": "Bad room",
		"members": []map[string]string{
			{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
		},
	})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupLastLocalMember) {
		t.Fatalf("remote-only create = %d %s", status, body)
	}
	// Duplicate display names are rejected case-insensitively.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/hosts/"+roomHost.hostID+"/groups", map[string]any{
		"name": "Dup room",
		"members": []map[string]string{
			{"hostId": roomHost.hostID, "botId": "bot_nova"},
			{"hostId": roomHost.hostID, "botId": "bot_dup"},
		},
	})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupMemberConflict) {
		t.Fatalf("duplicate create = %d %s", status, body)
	}

	snap := env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	if snap.Name != "Release room" || snap.HostID != roomHost.hostID || !snap.HostOnline ||
		snap.Folder != "group-release-room" || !strings.Contains(snap.WorkspacePath, "group-release-room") {
		t.Fatalf("created room = %+v", snap)
	}
	if len(snap.Members) != 2 || snap.LocalMemberCount != 1 || len(snap.Posts) != 0 || len(snap.PendingRequests) != 0 {
		t.Fatalf("created snapshot = %+v", snap)
	}
	if ws, ok := roomHost.workspace(snap.ID); !ok || ws.Folder != "group-release-room" {
		t.Fatalf("host workspace = %+v, %v", ws, ok)
	}
	nova := findMember(snap, "bot_nova")
	if nova == nil || nova.SessionID == "" || nova.Presence != "idle" || !nova.HostOnline {
		t.Fatalf("nova member = %+v", nova)
	}
	if scribe := findMember(snap, "bot_scribe"); scribe == nil || scribe.SessionID == "" || !scribe.HostOnline {
		t.Fatalf("scribe member = %+v", scribe)
	}

	// Summary lists the room on its host with counts.
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/hosts/"+roomHost.hostID+"/groups", nil)
	if status != http.StatusOK {
		t.Fatalf("list groups: %d %s", status, body)
	}
	groups := decodeGroups(t, body)
	if len(groups) != 1 || groups[0].ID != snap.ID || groups[0].WorkingCount != 0 ||
		groups[0].NeedsYouCount != 0 || len(groups[0].Members) != 2 || !groups[0].HostOnline {
		t.Fatalf("summaries = %+v", groups)
	}

	// Rename updates the snapshot and summary.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+snap.ID, map[string]any{"name": "Launch room"})
	if status != http.StatusOK {
		t.Fatalf("rename: %d %s", status, body)
	}
	if renamed := decodeGroup(t, body); renamed.Name != "Launch room" {
		t.Fatalf("renamed = %+v", renamed)
	}

	// Adding a duplicate name fails; adding Patch succeeds.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/members", map[string]any{
		"hostId": roomHost.hostID, "botId": "bot_dup",
	})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupMemberConflict) {
		t.Fatalf("add duplicate name = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/members", map[string]any{
		"hostId": roomHost.hostID, "botId": "bot_patch",
	})
	if status != http.StatusOK {
		t.Fatalf("add member: %d %s", status, body)
	}
	if withPatch := decodeGroup(t, body); len(withPatch.Members) != 3 || withPatch.LocalMemberCount != 2 {
		t.Fatalf("after add = %+v", withPatch.Members)
	}

	// Removing the remote member closes its seat and keeps history rows.
	scribe := findMember(env.getGroup(t, snap.ID), "bot_scribe")
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID+"/members/"+scribe.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("remove remote member: %d %s", status, body)
	}
	afterRemove := decodeGroup(t, body)
	if findMember(afterRemove, "bot_scribe") != nil || len(afterRemove.Members) != 2 {
		t.Fatalf("after remove = %+v", afterRemove.Members)
	}
	remoteHost.mu.Lock()
	closeCalls := append([]protocol.GroupMemberCloseParams(nil), remoteHost.closeCalls...)
	remoteHost.mu.Unlock()
	if len(closeCalls) != 1 || closeCalls[0].BotID != "bot_scribe" || closeCalls[0].GroupID != snap.ID {
		t.Fatalf("close calls = %+v", closeCalls)
	}
	// Removing a non-existent member returns 404.
	status, _ = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID+"/members/"+scribe.ID, nil)
	if status != http.StatusNotFound {
		t.Fatalf("repeat remove status = %d", status)
	}

	// The last local member cannot be removed.
	patch := findMember(env.getGroup(t, snap.ID), "bot_patch")
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID+"/members/"+patch.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("remove patch: %d %s", status, body)
	}
	nova = findMember(env.getGroup(t, snap.ID), "bot_nova")
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID+"/members/"+nova.ID, nil)
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupLastLocalMember) {
		t.Fatalf("remove last local = %d %s", status, body)
	}
	if still := findMember(env.getGroup(t, snap.ID), "bot_nova"); still == nil {
		t.Fatal("last local member was removed")
	}

	// Missing group routes return 404 group_not_found.
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/grp_missing", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), protocol.ErrGroupNotFound) {
		t.Fatalf("missing group = %d %s", status, body)
	}
}

func TestGroupPostMentionsDeliveryAndHandoffs(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_novabot", "Nova Bot", "Helper"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	snap := env.createRoomWithReplyMode(t, roomHost.hostID, "Release room", BotGroupReplyMode{Kind: groupReplyModeMentions},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_novabot"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	groupID := snap.ID

	// Longest-match mentions pick "Nova Bot" and ignore code spans.
	afterMulti := env.post(t, groupID, "@Nova Bot check this and `@Patch` please")
	post := afterMulti.Posts[0]
	if len(post.Turns) != 1 || post.Turns[0].MemberName != "Nova Bot" || post.Turns[0].Status != groupTurnQueued {
		t.Fatalf("multiword turns = %+v", post.Turns)
	}
	// Mentions inside inline/fenced code wake nobody.
	afterCode := env.post(t, groupID, "No one here: `@Nova`\n```\n@Patch\n```")
	codePost := afterCode.Posts[1]
	if len(codePost.Turns) != 0 {
		t.Fatalf("code post turns = %+v", codePost.Turns)
	}
	// @everyone wakes every active member once.
	afterEveryone := env.post(t, groupID, "@everyone @Nova sync up")
	everyonePost := afterEveryone.Posts[2]
	if len(everyonePost.Turns) != 4 {
		t.Fatalf("everyone turns = %d %+v", len(everyonePost.Turns), everyonePost.Turns)
	}
	// A fresh environment isolates the delivery/handoff flow from the mention probes above.
	env = newGroupTestEnv(t)
	roomHost = env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap = env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	groupID = snap.ID

	// A focused owner post wakes only the mentioned member.
	before := roomHost.wakeCount()
	posted := env.post(t, groupID, "@Nova prepare the release notes")
	postID := posted.Posts[0].ID
	post = *findPost(posted, postID)
	if len(post.Turns) != 1 || post.Turns[0].MemberName != "Nova" || post.Turns[0].Status != groupTurnQueued {
		t.Fatalf("focused post = %+v", post.Turns)
	}
	env.tick(t)
	afterTick := env.getGroup(t, groupID)
	post = *findPost(afterTick, postID)
	if len(post.Turns) != 1 || post.Turns[0].Status != groupTurnRunning || post.Turns[0].HostTurnID == "" {
		t.Fatalf("after delivery = %+v", post.Turns)
	}
	if roomHost.wakeCount() != before+1 {
		t.Fatalf("wake count delta = %d", roomHost.wakeCount()-before)
	}
	wake := roomHost.lastWake()
	if wake.BotID != "bot_nova" || wake.Origin != "group" || wake.OriginRef != postID ||
		!strings.Contains(wake.Text, "Release room") ||
		!strings.Contains(wake.Text, "prepare the release notes") ||
		!strings.Contains(wake.Text, "owner's post") {
		t.Fatalf("wake params = %+v", wake)
	}
	novaMember := findMember(afterTick, "bot_nova")
	novaSeat := roomHost.seatSession(groupID, "bot_nova")
	if novaSeat == nil || novaSeat.ID != novaMember.SessionID {
		t.Fatalf("nova seat = %+v member=%+v", novaSeat, novaMember)
	}
	// Provider completion records the reply, files, and queues a hand-off.
	hostTurnID := post.Turns[0].HostTurnID
	roomHost.setTurnFiles(novaSeat.ID, hostTurnID, protocol.GroupTurnFile{Path: "notes/tag-check.md", Change: "created"})
	roomHost.completeSeat(novaSeat.ID, "Draft is in `notes/tag-check.md`. @Patch please verify.")
	env.tick(t)
	afterComplete := env.getGroup(t, groupID)
	post = *findPost(afterComplete, postID)
	if len(post.Turns) != 2 {
		t.Fatalf("after hand-off turns = %+v", post.Turns)
	}
	root, handoff := post.Turns[0], post.Turns[1]
	if root.Status != groupTurnCompleted || !strings.Contains(root.ReplyText, "Draft is in") {
		t.Fatalf("root turn = %+v", root)
	}
	if handoff.MemberName != "Patch" || (handoff.Status != groupTurnQueued && handoff.Status != groupTurnRunning) ||
		!handoff.Handoff || handoff.ParentTurnID != root.ID || handoff.Depth != 1 ||
		handoff.TriggerKind != "handoff" || handoff.ParentMemberName != "Nova" {
		t.Fatalf("handoff turn = %+v", handoff)
	}
	fileIndex := env.fileIndex(t, groupID)
	if len(fileIndex.Files) != 1 || fileIndex.Files[0].Path != "notes/tag-check.md" ||
		fileIndex.Files[0].MemberName != "Nova" || fileIndex.Files[0].WorkspaceKind != "group" {
		t.Fatalf("file index = %+v", fileIndex)
	}
	roomHost.mu.Lock()
	turnFilesCalls := append([]protocol.GroupMemberTurnFilesParams(nil), roomHost.turnFilesCalls...)
	roomHost.mu.Unlock()
	if len(turnFilesCalls) == 0 || turnFilesCalls[0].GroupID != groupID ||
		turnFilesCalls[0].SessionID != novaSeat.ID || turnFilesCalls[0].TurnID != hostTurnID {
		t.Fatalf("turn files calls = %+v", turnFilesCalls)
	}
	// The hand-off is delivered with the parent's reply and post context.
	env.tick(t)
	wake = roomHost.lastWake()
	if wake.BotID != "bot_patch" || !strings.Contains(wake.Text, "hand-off from Nova") ||
		!strings.Contains(wake.Text, "prepare the release notes") ||
		!strings.Contains(wake.Text, "Draft is in") {
		t.Fatalf("handoff wake = %+v", wake)
	}
	patchSeat := roomHost.seatSession(groupID, "bot_patch")
	roomHost.completeSeat(patchSeat.ID, "Verified everything.")
	env.tick(t)
	finalSnap := env.getGroup(t, groupID)
	post = *findPost(finalSnap, postID)
	if len(post.Turns) != 2 || post.Turns[1].Status != groupTurnCompleted ||
		post.Turns[1].ReplyText != "Verified everything." {
		t.Fatalf("final turns = %+v", post.Turns)
	}
}

// driveGroupTurn runs a room tick so the post's active turn is running,
// completes that member's seat session with reply, and ticks again so the API
// records the completion and queues any mentions.
func driveGroupTurn(t *testing.T, env *groupTestEnv, host *fakeGroupHost, groupID, postID, reply string) BotGroupTurnSnapshot {
	t.Helper()
	env.tick(t)
	post := findPost(env.getGroup(t, groupID), postID)
	if post == nil {
		t.Fatalf("post %s not found", postID)
	}
	var active *BotGroupTurnSnapshot
	for index := range post.Turns {
		if post.Turns[index].Status == groupTurnRunning {
			active = &post.Turns[index]
			break
		}
	}
	if active == nil {
		t.Fatalf("no running turn for post %s: %+v", postID, post.Turns)
	}
	seat := host.seatSessionByID(active.SessionID)
	if seat == nil {
		t.Fatalf("missing seat session %q for turn %+v", active.SessionID, *active)
	}
	host.completeSeat(seat.ID, reply)
	env.tick(t)
	return *active
}

func groupHandoffBudgetLogLines(logged string) []string {
	var lines []string
	for _, line := range strings.Split(logged, "\n") {
		if strings.Contains(line, `msg="group handoff beyond previous budget"`) {
			lines = append(lines, line)
		}
	}
	return lines
}

func TestGroupHandoffSelfLoopBeyondOldPostAndMemberBudgets(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, roomHost.hostID, "Loop room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Nova start")
	postID := posted.Posts[0].ID

	const totalTurns = 15
	completed := make([]BotGroupTurnSnapshot, 0, totalTurns)
	for step := 0; step < totalTurns; step++ {
		reply := "@Nova continue"
		if step == totalTurns-1 {
			reply = "Loop finished."
		}
		turn := driveGroupTurn(t, env, roomHost, groupID, postID, reply)
		if turn.MemberName != "Nova" || turn.Depth != step || turn.Status != groupTurnRunning {
			t.Fatalf("turn %d = %+v", step, turn)
		}
		if step == 0 {
			if turn.ParentTurnID != "" || turn.TriggerKind != groupTriggerMention {
				t.Fatalf("root turn = %+v", turn)
			}
		} else if turn.ParentTurnID != completed[step-1].ID || turn.TriggerKind != "handoff" || !turn.Handoff {
			t.Fatalf("handoff turn %d = %+v", step, turn)
		}
		completed = append(completed, turn)
	}
	final := env.getGroup(t, groupID)
	post := findPost(final, postID)
	if post == nil || len(post.Turns) != totalTurns {
		t.Fatalf("final post = %+v, want %d turns", post, totalTurns)
	}
	novaTurns := 0
	for index, turn := range post.Turns {
		if turn.MemberName != "Nova" || turn.Status != groupTurnCompleted || turn.Depth != index {
			t.Fatalf("turn %d = %+v", index, turn)
		}
		novaTurns++
	}
	if novaTurns <= 3 {
		t.Fatalf("nova turns = %d, want > 3", novaTurns)
	}
	// An idle tick after the loop must not change the turn count.
	env.tick(t)
	if got := len(findPost(env.getGroup(t, groupID), postID).Turns); got != totalTurns {
		t.Fatalf("turns after idle tick = %d, want %d", got, totalTurns)
	}
}

func TestGroupHandoffChainBeyondOldDepthBudget(t *testing.T) {
	env := newGroupTestEnv(t)
	names := []string{"Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"}
	bots := make([]protocol.BotSnapshot, 0, len(names))
	members := make([]map[string]string, 0, len(names))
	for index, name := range names {
		botID := fmt.Sprintf("bot_chain_%d", index)
		bots = append(bots, testGroupBot(botID, name, "Member"))
		members = append(members, map[string]string{"hostId": "", "botId": botID})
	}
	roomHost := env.enrollHost(t, "room-host", bots...)
	for index := range members {
		members[index]["hostId"] = roomHost.hostID
	}
	snap := env.createRoom(t, roomHost.hostID, "Chain room", members...)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Alpha start the chain")
	postID := posted.Posts[0].ID

	const hops = 5
	for step := 0; step <= hops; step++ {
		reply := "Chain complete."
		if step < hops {
			reply = fmt.Sprintf("@%s continue the chain", names[step+1])
		}
		turn := driveGroupTurn(t, env, roomHost, groupID, postID, reply)
		if turn.MemberName != names[step] || turn.Depth != step || turn.Status != groupTurnRunning {
			t.Fatalf("turn %d = %+v, want %s", step, turn, names[step])
		}
	}
	final := env.getGroup(t, groupID)
	post := findPost(final, postID)
	if post == nil || len(post.Turns) != hops+1 {
		t.Fatalf("final post = %+v, want %d turns", post, hops+1)
	}
	for index, turn := range post.Turns {
		if turn.MemberName != names[index] || turn.Depth != index || turn.Status != groupTurnCompleted {
			t.Fatalf("turn %d = %+v", index, turn)
		}
		if index > 0 && (!turn.Handoff || turn.ParentTurnID != post.Turns[index-1].ID) {
			t.Fatalf("turn %d parent = %q, want %q", index, turn.ParentTurnID, post.Turns[index-1].ID)
		}
	}
	if post.Turns[hops].Depth <= 3 {
		t.Fatalf("final depth = %d, want > 3", post.Turns[hops].Depth)
	}
}

func TestGroupHandoffPingPongBeyondAllOldBudgets(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_alpha", "Alpha", "Member"),
		testGroupBot("bot_bravo", "Bravo", "Member"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Ping-pong room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_alpha"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_bravo"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Alpha start ping-pong")
	postID := posted.Posts[0].ID

	const totalTurns = 16
	memberTurns := map[string]int{}
	for step := 0; step < totalTurns; step++ {
		want, next := "Alpha", "Bravo"
		if step%2 == 1 {
			want, next = "Bravo", "Alpha"
		}
		reply := fmt.Sprintf("@%s your turn", next)
		if step == totalTurns-1 {
			reply = "Ping-pong complete."
		}
		turn := driveGroupTurn(t, env, roomHost, groupID, postID, reply)
		if turn.MemberName != want || turn.Depth != step || turn.Status != groupTurnRunning {
			t.Fatalf("turn %d = %+v, want %s", step, turn, want)
		}
		memberTurns[want]++
	}
	final := env.getGroup(t, groupID)
	post := findPost(final, postID)
	if post == nil || len(post.Turns) != totalTurns {
		t.Fatalf("final post = %+v, want %d turns", post, totalTurns)
	}
	for index, turn := range post.Turns {
		if turn.Status != groupTurnCompleted || turn.Depth != index {
			t.Fatalf("turn %d = %+v", index, turn)
		}
		if index > 0 && (!turn.Handoff || turn.ParentTurnID != post.Turns[index-1].ID) {
			t.Fatalf("turn %d = %+v", index, turn)
		}
	}
	if memberTurns["Alpha"] <= 3 || memberTurns["Bravo"] <= 3 {
		t.Fatalf("member turns = %+v, want both > 3", memberTurns)
	}
	if len(post.Turns) <= 12 {
		t.Fatalf("post turns = %d, want > 12", len(post.Turns))
	}
	if post.Turns[len(post.Turns)-1].Depth <= 3 {
		t.Fatalf("final depth = %d, want > 3", post.Turns[len(post.Turns)-1].Depth)
	}
}

func TestGroupPostAudienceBeyondOldTurnBudget(t *testing.T) {
	var logBuf bytes.Buffer
	env := newGroupTestEnvWithLogger(t, testTextLogger(&logBuf))
	const memberCount = 14
	bots := make([]protocol.BotSnapshot, 0, memberCount)
	members := make([]map[string]string, 0, memberCount)
	for index := 0; index < memberCount; index++ {
		botID := fmt.Sprintf("bot_member_%02d", index)
		bots = append(bots, testGroupBot(botID, fmt.Sprintf("Member %02d", index), "Member"))
		members = append(members, map[string]string{"hostId": "", "botId": botID})
	}
	roomHost := env.enrollHost(t, "room-host", bots...)
	for index := range members {
		members[index]["hostId"] = roomHost.hostID
	}
	snap := env.createRoom(t, roomHost.hostID, "Audience room", members...)
	posted := env.post(t, snap.ID, "@everyone roll call")
	post := posted.Posts[0]
	if len(post.Turns) != memberCount {
		t.Fatalf("audience turns = %d, want %d: %+v", len(post.Turns), memberCount, post.Turns)
	}
	seen := make(map[string]bool, memberCount)
	for index, turn := range post.Turns {
		if turn.Status != groupTurnQueued || turn.Depth != 0 || turn.TriggerKind != groupTriggerEveryone {
			t.Fatalf("turn %d = %+v", index, turn)
		}
		if turn.MemberID == "" || seen[turn.MemberID] {
			t.Fatalf("turn %d duplicate/empty member: %+v", index, turn)
		}
		seen[turn.MemberID] = true
	}
	if len(seen) != memberCount {
		t.Fatalf("distinct members = %d, want %d", len(seen), memberCount)
	}
	lines := groupHandoffBudgetLogLines(logBuf.String())
	var fanoutLine string
	for _, line := range lines {
		if strings.Contains(line, "postId="+post.ID) && strings.Contains(line, "memberCount=14") {
			fanoutLine = line
			break
		}
	}
	if fanoutLine == "" {
		t.Fatalf("missing beyond-budget audience log: %q", logBuf.String())
	}
	for _, want := range []string{"total=14", "memberTurns=0", "depth=0"} {
		if !strings.Contains(fanoutLine, want) {
			t.Fatalf("fanout log %q missing %q", fanoutLine, want)
		}
	}
}

func TestGroupPostSnapshotHasNoHandoffLimitReached(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, roomHost.hostID, "Snapshot room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	env.post(t, snap.ID, "@Nova hello")
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get group: %d %s", status, body)
	}
	if strings.Contains(string(body), "handoffLimitReached") {
		t.Fatalf("snapshot JSON still exposes handoffLimitReached: %s", body)
	}
	var raw struct {
		Group struct {
			Posts []map[string]any `json:"posts"`
		} `json:"group"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatalf("decode raw snapshot: %v (%s)", err, body)
	}
	if len(raw.Group.Posts) != 1 {
		t.Fatalf("raw posts = %+v", raw.Group.Posts)
	}
	if _, ok := raw.Group.Posts[0]["handoffLimitReached"]; ok {
		t.Fatalf("post JSON has handoffLimitReached: %+v", raw.Group.Posts[0])
	}
	if _, ok := raw.Group.Posts[0]["unasked"]; !ok {
		t.Fatalf("post JSON missing expected unasked key: %+v", raw.Group.Posts[0])
	}
	if _, ok := reflect.TypeOf(BotGroupPostSnapshot{}).FieldByName("HandoffLimitReached"); ok {
		t.Fatal("BotGroupPostSnapshot still has HandoffLimitReached field")
	}
	if _, ok := reflect.TypeOf(BotGroupPost{}).FieldByName("HandoffLimitReached"); ok {
		t.Fatal("BotGroupPost still has HandoffLimitReached field")
	}
}

func TestGroupHandoffBeyondPreviousBudgetLogsWithoutBlocking(t *testing.T) {
	var logBuf bytes.Buffer
	env := newGroupTestEnvWithLogger(t, testTextLogger(&logBuf))
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, roomHost.hostID, "Log room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Nova start")
	postID := posted.Posts[0].ID
	nova := findMember(env.getGroup(t, groupID), "bot_nova")
	if nova == nil {
		t.Fatal("missing Nova member")
	}

	// The first two hand-offs stay within the removed budget and must not log.
	for step := 0; step < 2; step++ {
		driveGroupTurn(t, env, roomHost, groupID, postID, "@Nova continue")
	}
	if lines := groupHandoffBudgetLogLines(logBuf.String()); len(lines) != 0 {
		t.Fatalf("logged beyond-budget hand-off before crossing old thresholds: %v", lines)
	}

	const totalTurns = 14
	for step := 2; step < totalTurns; step++ {
		reply := "@Nova continue"
		if step == totalTurns-1 {
			reply = "Log loop finished."
		}
		driveGroupTurn(t, env, roomHost, groupID, postID, reply)
	}
	final := env.getGroup(t, groupID)
	post := findPost(final, postID)
	if post == nil || len(post.Turns) != totalTurns {
		t.Fatalf("final post = %+v, want %d turns", post, totalTurns)
	}
	for index, turn := range post.Turns {
		if turn.Status != groupTurnCompleted || turn.Depth != index {
			t.Fatalf("turn %d = %+v", index, turn)
		}
	}
	lines := groupHandoffBudgetLogLines(logBuf.String())
	if len(lines) == 0 {
		t.Fatal("expected a beyond-previous-budget log line")
	}
	var memberBudget, depthBudget, postBudget bool
	for _, line := range lines {
		if !strings.Contains(line, "level=INFO") ||
			!strings.Contains(line, "postId="+postID) ||
			!strings.Contains(line, "memberId="+nova.ID) {
			t.Fatalf("log line missing base fields: %q", line)
		}
		for _, want := range []string{"total=", "memberTurns=", "depth="} {
			if !strings.Contains(line, want) {
				t.Fatalf("log line %q missing %q", line, want)
			}
		}
		if strings.Contains(line, "total=4") && strings.Contains(line, "memberTurns=4") &&
			strings.Contains(line, "depth=3") {
			memberBudget = true
		}
		if strings.Contains(line, "depth=4") {
			depthBudget = true
		}
		if strings.Contains(line, "total=13") {
			postBudget = true
		}
	}
	if !memberBudget || !depthBudget || !postBudget {
		t.Fatalf("beyond-budget log lines missing member/depth/post cases: member=%v depth=%v post=%v (%v)",
			memberBudget, depthBudget, postBudget, lines)
	}
}

func TestGroupApprovalFlowAndFirstAnswerWins(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_forge", "Forge", "Builder"))
	snap := env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_forge"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Forge run the release build")
	postID := posted.Posts[0].ID
	env.tick(t)
	seat := roomHost.seatSession(groupID, "bot_forge")
	if seat == nil {
		t.Fatal("missing forge seat")
	}
	roomHost.setSeatRequest(seat.ID, "req_perm_1", "permission", map[string]any{
		"tool": "Bash", "title": "Run the release build?",
		"description": "Forge wants to run the release build.",
		"command":     "pnpm build:release",
	})
	env.tick(t)
	waiting := env.getGroup(t, groupID)
	post := findPost(waiting, postID)
	if post.Turns[0].Status != groupTurnWaiting || post.Turns[0].PendingRequest == nil ||
		post.Turns[0].PendingRequest.RequestID != "req_perm_1" {
		t.Fatalf("waiting turn = %+v", post.Turns[0])
	}
	if len(waiting.PendingRequests) != 1 || waiting.PendingRequests[0].MemberName != "Forge" ||
		waiting.PendingRequests[0].Request.RequestID != "req_perm_1" {
		t.Fatalf("pending requests = %+v", waiting.PendingRequests)
	}
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/hosts/"+roomHost.hostID+"/groups", nil)
	if status != http.StatusOK {
		t.Fatalf("summaries: %d %s", status, body)
	}
	if summaries := decodeGroups(t, body); len(summaries) != 1 || summaries[0].NeedsYouCount != 1 {
		t.Fatalf("needs-you summary = %+v", summaries)
	}

	// First answer wins and records a receipt.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/requests/req_perm_1/respond",
		map[string]any{"decision": "allow"})
	if status != http.StatusOK {
		t.Fatalf("respond: %d %s", status, body)
	}
	answered := decodeGroup(t, body)
	if len(answered.PendingRequests) != 0 {
		t.Fatalf("pending after respond = %+v", answered.PendingRequests)
	}
	post = findPost(answered, postID)
	if post.Turns[0].Status != groupTurnRunning || len(post.Receipts) != 1 {
		t.Fatalf("after respond = %+v receipts=%+v", post.Turns[0], post.Receipts)
	}
	receipt := post.Receipts[0]
	if receipt.Kind != "approval" || receipt.MemberName != "Forge" || receipt.Detail != "pnpm build:release" ||
		receipt.Decision != "Allow once" || receipt.Actor != "You" {
		t.Fatalf("receipt = %+v", receipt)
	}
	roomHost.mu.Lock()
	permResp := append([]protocol.SessionRespondPermissionParams(nil), seat.PermissionResp...)
	roomHost.mu.Unlock()
	if len(permResp) != 1 || permResp[0].RequestID != "req_perm_1" || permResp[0].Decision != "allow" {
		t.Fatalf("permission responses = %+v", permResp)
	}
	// Second answer gets a clean conflict.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/requests/req_perm_1/respond",
		map[string]any{"decision": "deny"})
	if status != http.StatusConflict || !strings.Contains(string(body), "already answered") {
		t.Fatalf("second respond = %d %s", status, body)
	}

	// A question request records an answer receipt.
	roomHost.setSeatRequest(seat.ID, "req_q_1", "question", map[string]any{
		"question": "Which tag should I use?", "options": []string{"v0.94.1", "v0.94.2"},
	})
	env.tick(t)
	if pending := env.getGroup(t, groupID).PendingRequests; len(pending) != 1 ||
		pending[0].Request.Kind != "question" {
		t.Fatalf("question pending = %+v", pending)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/requests/req_q_1/respond",
		map[string]any{"answers": []string{"v0.94.1"}})
	if status != http.StatusOK {
		t.Fatalf("question respond: %d %s", status, body)
	}
	questionSnap := decodeGroup(t, body)
	post = findPost(questionSnap, postID)
	if len(post.Receipts) != 2 || post.Receipts[1].Kind != "answer" ||
		post.Receipts[1].Detail != "Which tag should I use?" || post.Receipts[1].Decision != "v0.94.1" {
		t.Fatalf("question receipts = %+v", post.Receipts)
	}

	// An externally resolved request reconciles with a receipt and stays cleared.
	roomHost.setSeatRequest(seat.ID, "req_conflict", "permission", map[string]any{
		"tool": "Bash", "command": "rm -rf build",
	})
	env.tick(t)
	if pending := env.getGroup(t, groupID).PendingRequests; len(pending) != 1 {
		t.Fatalf("conflict pending = %+v", pending)
	}
	roomHost.resolveSeatRequestExternally(seat.ID, "req_conflict", map[string]any{"decision": "deny"})
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/requests/req_conflict/respond",
		map[string]any{"decision": "allow"})
	if status != http.StatusConflict || !strings.Contains(string(body), "already answered") {
		t.Fatalf("conflict respond = %d %s", status, body)
	}
	reconciled := env.getGroup(t, groupID)
	post = findPost(reconciled, postID)
	if len(reconciled.PendingRequests) != 0 {
		t.Fatalf("reconciled pending = %+v", reconciled.PendingRequests)
	}
	last := post.Receipts[len(post.Receipts)-1]
	if last.RequestID != "req_conflict" || last.Decision != "Deny" {
		t.Fatalf("reconciled receipt = %+v", last)
	}
	// Invalid input is rejected cleanly.
	roomHost.setSeatRequest(seat.ID, "req_invalid", "permission", map[string]any{"command": "pnpm test"})
	env.tick(t)
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/requests/req_invalid/respond",
		map[string]any{"decision": "maybe"})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "decision must be") {
		t.Fatalf("invalid decision = %d %s", status, body)
	}
}

func TestGroupPendingRequestSurvivesRestartFromHistory(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, roomHost.hostID, "Restart room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Nova ask first")
	postID := posted.Posts[0].ID
	env.tick(t)
	seat := roomHost.seatSession(groupID, "bot_nova")
	roomHost.setSeatRequest(seat.ID, "req_restart", "permission", map[string]any{
		"tool": "Bash", "command": "pnpm build", "title": "Build?",
	})
	env.tick(t)
	if pending := env.getGroup(t, groupID).PendingRequests; len(pending) != 1 {
		t.Fatalf("pending before restart = %+v", pending)
	}
	// Simulate an API restart where the stored pending snapshot was not yet
	// persisted; the host session history still has the pending request.
	if _, err := env.app.store.db.Exec(`UPDATE bot_group_turns
SET pending_request_json = '', status = 'running' WHERE group_id = ?`, groupID); err != nil {
		t.Fatal(err)
	}
	// A turn left delivering by a crash is reset to queued at boot.
	stuck := BotGroupTurn{
		ID: "gturn_stuck", PostID: postID, GroupID: groupID, MemberID: snap.Members[0].ID,
		Attempt: 9, QueueSeq: 99, Status: groupTurnDelivering, TriggerKind: "retry",
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	if err := env.app.store.insertBotGroupTurn(context.Background(), stuck); err != nil {
		t.Fatal(err)
	}
	fresh := newBotGroupService(env.app, time.Hour)
	if err := fresh.recover(); err != nil {
		t.Fatal(err)
	}
	if recovered, err := env.app.store.getBotGroupTurn(context.Background(), "gturn_stuck"); err != nil || recovered.Status != groupTurnQueued {
		t.Fatalf("stuck turn after recover = %+v, %v", recovered, err)
	}
	if _, err := env.app.store.db.Exec(`DELETE FROM bot_group_turns WHERE id = 'gturn_stuck'`); err != nil {
		t.Fatal(err)
	}
	fresh.runTick(context.Background())
	recovered := env.getGroup(t, groupID)
	post := findPost(recovered, postID)
	if len(recovered.PendingRequests) != 1 || recovered.PendingRequests[0].Request.RequestID != "req_restart" {
		t.Fatalf("recovered pending = %+v turns=%+v", recovered.PendingRequests, post.Turns)
	}
	if post.Turns[0].Status != groupTurnWaiting {
		t.Fatalf("recovered turn = %+v", post.Turns[0])
	}
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/requests/req_restart/respond",
		map[string]any{"decision": "always"})
	if status != http.StatusOK {
		t.Fatalf("respond after restart: %d %s", status, body)
	}
	if receipts := findPost(decodeGroup(t, body), postID).Receipts; len(receipts) != 1 ||
		receipts[0].Decision != "Allow for session" || receipts[0].RequestID != "req_restart" {
		t.Fatalf("receipt after restart = %+v", receipts)
	}
}

func TestGroupOfflineDeliveryStopAndRetry(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	snap := env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	groupID := snap.ID
	env.disconnectHost(t, remoteHost)
	posted := env.post(t, groupID, "@Scribe check the tag")
	postID := posted.Posts[0].ID
	env.tick(t)
	waiting := env.getGroup(t, groupID)
	post := findPost(waiting, postID)
	if post.Turns[0].Status != groupTurnWaitingHost {
		t.Fatalf("offline turn = %+v", post.Turns[0])
	}
	if remoteHost.wakeCount() != 0 {
		t.Fatalf("offline host was woken %d times", remoteHost.wakeCount())
	}
	// Reconnect delivers automatically on the next tick.
	env.reconnectHost(t, remoteHost)
	env.tick(t)
	delivered := env.getGroup(t, groupID)
	post = findPost(delivered, postID)
	if post.Turns[0].Status != groupTurnRunning || env.getGroup(t, groupID).Members[1].Presence == "offline" {
		t.Fatalf("reconnected turn = %+v", post.Turns[0])
	}
	if remoteHost.wakeCount() != 1 {
		t.Fatalf("wake count after reconnect = %d", remoteHost.wakeCount())
	}
	// Stopping the room cancels the running turn on its host and keeps queued
	// turns paused in the per-seat queue instead of dropping them.
	env.post(t, groupID, "@Scribe second") // queued behind Scribe's active turn
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/stop", nil)
	if status != http.StatusOK {
		t.Fatalf("stop: %d %s", status, body)
	}
	stopped := decodeGroup(t, body)
	if !stopped.Stopped || len(stopped.Posts) < 2 {
		t.Fatalf("stopped room = %+v", stopped)
	}
	for _, p := range stopped.Posts {
		for _, turn := range p.Turns {
			if p.ID == postID {
				if turn.Status != groupTurnCancelled || turn.Outcome != "stopped" {
					t.Fatalf("active turn after stop = %+v", turn)
				}
				continue
			}
			if turn.Status != groupTurnQueued || !turn.Paused || turn.Outcome != "" {
				t.Fatalf("queued turn after stop = %+v", turn)
			}
		}
	}
	seat := remoteHost.seatSession(groupID, "bot_scribe")
	if seat == nil || len(seat.CancelCalls) == 0 {
		t.Fatalf("cancel calls = %+v", seat)
	}
	// New posts resume the room and deliver.
	resumed := env.post(t, groupID, "@Scribe try again")
	if resumed.Stopped {
		t.Fatal("new post did not resume room")
	}
	env.tick(t)
	lastPost := resumed.Posts[len(resumed.Posts)-1]
	if got := findPost(env.getGroup(t, groupID), lastPost.ID).Turns[0].Status; got != groupTurnRunning {
		t.Fatalf("resumed turn status = %s", got)
	}
	// A failed turn stores its error and Retry creates a new attempt.
	remoteHost.failSeat(seat.ID, "model crashed")
	env.tick(t)
	failed := env.getGroup(t, groupID)
	failedTurn := findPost(failed, lastPost.ID).Turns[0]
	if failedTurn.Status != groupTurnFailed || !strings.Contains(failedTurn.Error, "model crashed") {
		t.Fatalf("failed turn = %+v", failedTurn)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/turns/"+failedTurn.ID+"/retry", nil)
	if status != http.StatusOK {
		t.Fatalf("retry: %d %s", status, body)
	}
	retried := findPost(decodeGroup(t, body), lastPost.ID)
	if len(retried.Turns) != 2 || retried.Turns[1].Attempt != 2 || retried.Turns[1].Status != groupTurnQueued ||
		retried.Turns[1].TriggerKind != "retry" {
		t.Fatalf("retried turns = %+v", retried.Turns)
	}
	env.tick(t)
	seat = remoteHost.seatSession(groupID, "bot_scribe")
	remoteHost.completeSeat(seat.ID, "Retried and done.")
	env.tick(t)
	completed := findPost(env.getGroup(t, groupID), lastPost.ID)
	if completed.Turns[1].Status != groupTurnCompleted || completed.Turns[1].ReplyText != "Retried and done." {
		t.Fatalf("completed retry = %+v", completed.Turns)
	}
	status, _ = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/turns/"+completed.Turns[1].ID+"/retry", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("retry completed status = %d", status)
	}
	// Posting on an offline room host fails and leaves no post behind.
	beforePosts := len(env.getGroup(t, groupID).Posts)
	env.disconnectHost(t, roomHost)
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{"text": "@Nova?"})
	if status != http.StatusServiceUnavailable || !strings.Contains(string(body), protocol.ErrHostOffline) {
		t.Fatalf("offline post = %d %s", status, body)
	}
	env.reconnectHost(t, roomHost)
	if got := len(env.getGroup(t, groupID).Posts); got != beforePosts {
		t.Fatalf("post count after failed post = %d, want %d", got, beforePosts)
	}
	status, _ = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{"text": "  "})
	if status != http.StatusBadRequest {
		t.Fatalf("empty post status = %d", status)
	}
}

func TestGroupDeleteCleanupAndBotDeletion(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
		testGroupBot("bot_relay", "Relay", "Helper"),
	)
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))

	// Deleting a room with online hosts cancels turns, closes seats and removes the workspace.
	snap := env.createRoom(t, roomHost.hostID, "Online room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	env.post(t, snap.ID, "@Nova working")
	env.tick(t)
	status, body := groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusOK || !strings.Contains(string(body), "true") {
		t.Fatalf("delete online: %d %s", status, body)
	}
	if status, _ := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID, nil); status != http.StatusNotFound {
		t.Fatalf("deleted group status = %d", status)
	}
	if _, ok := roomHost.workspace(snap.ID); ok {
		t.Fatal("workspace row still exists on host")
	}
	roomHost.mu.Lock()
	deleteCalls := append([]string(nil), roomHost.workspaceDeleteCalls...)
	roomHost.mu.Unlock()
	if len(deleteCalls) != 1 || deleteCalls[0] != snap.ID {
		t.Fatalf("workspace delete calls = %+v", deleteCalls)
	}

	// A host-side workspace deletion failure keeps the room and reports the error.
	failSnap := env.createRoom(t, roomHost.hostID, "Fail room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = protocol.Errorf(protocol.ErrGroupConflict, "folder is busy")
	roomHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+failSnap.ID, nil)
	if status != http.StatusConflict || !strings.Contains(string(body), "folder is busy") {
		t.Fatalf("failed delete = %d %s", status, body)
	}
	if got := env.getGroup(t, failSnap.ID); got.ID != failSnap.ID {
		t.Fatalf("room after failed delete = %+v", got)
	}
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = nil
	roomHost.mu.Unlock()

	// Offline room host delete removes API records and retries workspace cleanup on reconnect.
	offlineSnap := env.createRoom(t, roomHost.hostID, "Offline room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	env.disconnectHost(t, roomHost)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+offlineSnap.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("delete offline: %d %s", status, body)
	}
	if status, _ := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+offlineSnap.ID, nil); status != http.StatusNotFound {
		t.Fatalf("offline deleted group status = %d", status)
	}
	cleanups, err := env.app.store.listBotGroupCleanups(context.Background(), 10)
	if err != nil || len(cleanups) == 0 {
		t.Fatalf("cleanups = %+v, %v", cleanups, err)
	}
	env.reconnectHost(t, roomHost)
	env.tick(t)
	if _, ok := roomHost.workspace(offlineSnap.ID); ok {
		t.Fatal("offline workspace was not cleaned up after reconnect")
	}
	cleanups, _ = env.app.store.listBotGroupCleanups(context.Background(), 10)
	if len(cleanups) != 0 {
		t.Fatalf("cleanups after retry = %+v", cleanups)
	}

	// A remote member on an offline host gets a deferred seat cleanup.
	remoteSnap := env.createRoom(t, roomHost.hostID, "Remote offline room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	env.disconnectHost(t, remoteHost)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+remoteSnap.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("delete remote offline: %d %s", status, body)
	}
	remoteHost.mu.Lock()
	beforeClose := len(remoteHost.closeCalls)
	remoteHost.mu.Unlock()
	env.reconnectHost(t, remoteHost)
	env.tick(t)
	remoteHost.mu.Lock()
	afterClose := len(remoteHost.closeCalls)
	remoteHost.mu.Unlock()
	if afterClose <= beforeClose {
		t.Fatal("deferred remote seat close was not retried")
	}

	// Deleting a Bot removes its memberships; losing the last local member is visible and blocks posting.
	botSnap := env.createRoom(t, roomHost.hostID, "Bot life room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/hosts/"+roomHost.hostID+"/bots/bot_nova", nil)
	if status != http.StatusOK {
		t.Fatalf("delete bot: %d %s", status, body)
	}
	afterBot := env.getGroup(t, botSnap.ID)
	if len(afterBot.Members) != 1 || afterBot.Members[0].BotID != "bot_patch" || afterBot.LocalMemberCount != 1 {
		t.Fatalf("after bot delete = %+v", afterBot.Members)
	}
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/hosts/"+roomHost.hostID+"/bots/bot_patch", nil)
	if status != http.StatusOK {
		t.Fatalf("delete second bot: %d %s", status, body)
	}
	orphan := env.getGroup(t, botSnap.ID)
	if len(orphan.Members) != 0 || orphan.LocalMemberCount != 0 {
		t.Fatalf("orphan room = %+v", orphan)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+botSnap.ID+"/posts", map[string]any{"text": "hello"})
	if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrGroupLastLocalMember) {
		t.Fatalf("post without local member = %d %s", status, body)
	}
	// Add a replacement local member and post again.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+botSnap.ID+"/members", map[string]any{
		"hostId": roomHost.hostID, "botId": "bot_relay",
	})
	if status != http.StatusOK {
		t.Fatalf("add replacement member: %d %s", status, body)
	}
	if repaired := decodeGroup(t, body); repaired.LocalMemberCount != 1 || len(repaired.Members) != 1 {
		t.Fatalf("repaired = %+v", repaired)
	}
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+botSnap.ID+"/posts", map[string]any{"text": "@Relay hi"})
	if status != http.StatusOK {
		t.Fatalf("post after repair: %d %s", status, body)
	}
}

func TestGroupFilesRoutesAndMemberProxy(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	snap := env.createRoom(t, roomHost.hostID, "Files room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	groupID := snap.ID
	roomHost.mu.Lock()
	roomHost.groupListings[groupID] = map[string][]protocol.FileEntry{
		"": {{Name: "notes", Path: "notes", Kind: "directory"}, {Name: "plan.md", Path: "plan.md", Kind: "file"}},
	}
	groupClip := mediaFixture(4096)
	roomHost.groupFiles[groupID] = map[string]fakeGroupFile{
		"plan.md":  {data: "# Plan"},
		"clip.mp4": {data: string(groupClip)},
	}
	remoteHost.mu.Lock()
	remoteHost.botListings["bot_scribe"] = map[string][]protocol.FileEntry{
		"": {{Name: "draft.md", Path: "draft.md", Kind: "file"}},
	}
	memberVoice := mediaFixture(2048)
	remoteHost.botContents["bot_scribe"] = map[string]string{"draft.md": "# Draft", "voice.mp3": string(memberVoice)}
	roomHost.botContents["bot_nova"] = map[string]string{"home-clip.mp4": string(groupClip)}
	remoteHost.mu.Unlock()
	roomHost.mu.Unlock()

	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/files", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "plan.md") {
		t.Fatalf("room files list = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/file?path=plan.md", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "# Plan") {
		t.Fatalf("room file read = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/file/preview?path=plot.png", nil)
	if status != http.StatusOK || len(body) == 0 {
		t.Fatalf("room file preview = %d (%d bytes)", status, len(body))
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/file?path=../secret.md", nil)
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrInvalidRequest) {
		t.Fatalf("room traversal = %d %s", status, body)
	}

	scribe := findMember(snap, "bot_scribe")
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/members/"+scribe.ID+"/files", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "draft.md") {
		t.Fatalf("member files list = %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/members/"+scribe.ID+"/file?path=draft.md", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "# Draft") {
		t.Fatalf("member file read = %d %s", status, body)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/members/"+scribe.ID+"/file/preview?path=plot.png", nil)
	if status != http.StatusOK {
		t.Fatalf("member file preview = %d", status)
	}
	// Room, member and Bot media stream with HTTP byte ranges.
	mediaGET := func(path, rangeHeader string) (*http.Response, []byte) {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, env.server.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer admin_test")
		if rangeHeader != "" {
			req.Header.Set("Range", rangeHeader)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if readErr != nil {
			t.Fatal(readErr)
		}
		return resp, body
	}
	resp, body := mediaGET("/v1/groups/"+groupID+"/file/media?path=clip.mp4", "bytes=100-299")
	if resp.StatusCode != http.StatusPartialContent || string(body) != string(groupClip[100:300]) {
		t.Fatalf("room media range = %d (%d bytes)", resp.StatusCode, len(body))
	}
	if got := resp.Header.Get("Content-Type"); got != "video/mp4" {
		t.Fatalf("room media type = %q", got)
	}
	if got := resp.Header.Get("Content-Range"); got != "bytes 100-299/4096" {
		t.Fatalf("room media content-range = %q", got)
	}
	resp, body = mediaGET("/v1/groups/"+groupID+"/members/"+scribe.ID+"/file/media?path=voice.mp3", "")
	if resp.StatusCode != http.StatusOK || len(body) != len(memberVoice) {
		t.Fatalf("member media = %d (%d bytes)", resp.StatusCode, len(body))
	}
	if got := resp.Header.Get("Content-Type"); got != "audio/mpeg" {
		t.Fatalf("member media type = %q", got)
	}
	resp, body = mediaGET("/v1/hosts/"+roomHost.hostID+"/bots/bot_nova/file/media?path=home-clip.mp4", "bytes=0-9")
	if resp.StatusCode != http.StatusPartialContent || string(body) != string(groupClip[:10]) {
		t.Fatalf("bot media range = %d (%d bytes)", resp.StatusCode, len(body))
	}
	resp, body = mediaGET("/v1/groups/"+groupID+"/file/media?path=plan.md", "")
	if resp.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("unsupported room media = %d %s", resp.StatusCode, body)
	}
	resp, body = mediaGET("/v1/groups/"+groupID+"/members/gmem_missing/file/media?path=voice.mp3", "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("missing member media = %d %s", resp.StatusCode, body)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/members/gmem_missing/files", nil)
	if status != http.StatusNotFound {
		t.Fatalf("missing member files = %d", status)
	}
	env.disconnectHost(t, remoteHost)
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID+"/members/"+scribe.ID+"/files", nil)
	if status != http.StatusServiceUnavailable || !strings.Contains(string(body), protocol.ErrHostOffline) {
		t.Fatalf("offline member files = %d %s", status, body)
	}
}

func TestGroupEventsWebSocketTicketAndFrames(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	// A group-events ticket does not require an online host id.
	status, body := groupHTTP(t, env, http.MethodPost, "/v1/ws-tickets", map[string]any{"purpose": "group-events"})
	if status != http.StatusOK {
		t.Fatalf("group ticket: %d %s", status, body)
	}
	var ticket struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(body, &ticket); err != nil || ticket.Ticket == "" {
		t.Fatalf("ticket response = %s", body)
	}
	wsURL := "ws" + strings.TrimPrefix(env.server.URL, "http") + "/v1/groups/events?ticket=" + ticket.Ticket
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial group events: %v", err)
	}
	defer ws.CloseNow()
	ready := readWSFrame(t, ws)
	if ready["type"] != "ready" {
		t.Fatalf("ready frame = %+v", ready)
	}
	// Reusing the ticket is rejected.
	if _, resp, err := websocket.Dial(ctx, wsURL, nil); err == nil {
		t.Fatal("reused ticket connected")
	} else if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("reused ticket status = %+v err=%v", resp, err)
	}
	snap := env.createRoom(t, roomHost.hostID, "Events room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	env.post(t, snap.ID, "@Nova hello")
	// Frames flush once per service tick; groups.changed and group.changed coalesce.
	env.tick(t)
	sawAll := false
	sawGroup := false
	for i := 0; i < 4 && (!sawAll || !sawGroup); i++ {
		frame := readWSFrame(t, ws)
		switch frame["type"] {
		case "groups.changed":
			sawAll = true
		case "group.changed":
			if frame["groupId"] == snap.ID {
				sawGroup = true
			}
		}
	}
	if !sawAll || !sawGroup {
		t.Fatalf("frames missing: all=%v group=%v", sawAll, sawGroup)
	}
	// Rename emits a group.changed frame on the next tick.
	status, body = groupHTTP(t, env, http.MethodPatch, "/v1/groups/"+snap.ID, map[string]any{"name": "Events room II"})
	if status != http.StatusOK {
		t.Fatalf("rename event room: %d %s", status, body)
	}
	env.tick(t)
	frame := readWSFrame(t, ws)
	for frame["type"] != "group.changed" && frame["type"] != "groups.changed" {
		frame = readWSFrame(t, ws)
	}
	if frame["type"] != "group.changed" || frame["groupId"] != snap.ID {
		// Drain at most one more frame to find group.changed.
		if frame["type"] == "groups.changed" {
			frame = readWSFrame(t, ws)
		}
	}
	if frame["type"] != "group.changed" || frame["groupId"] != snap.ID {
		t.Fatalf("rename frame = %+v", frame)
	}
	// A bad ticket is rejected.
	badURL := "ws" + strings.TrimPrefix(env.server.URL, "http") + "/v1/groups/events?ticket=ws_bad"
	if _, resp, err := websocket.Dial(ctx, badURL, nil); err == nil {
		t.Fatal("bad ticket connected")
	} else if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bad ticket status = %+v err=%v", resp, err)
	}
}

func TestGroupStoreMigrationAndSummaries(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	// Unknown host listing is 404.
	status, _ := groupHTTP(t, env, http.MethodGet, "/v1/hosts/hst_missing/groups", nil)
	if status != http.StatusNotFound {
		t.Fatalf("unknown host groups status = %d", status)
	}
	// Offline room host still lists summaries with hostOnline=false.
	snap := env.createRoom(t, roomHost.hostID, "Offline summary",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	env.disconnectHost(t, roomHost)
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/hosts/"+roomHost.hostID+"/groups", nil)
	if status != http.StatusOK {
		t.Fatalf("offline summaries: %d %s", status, body)
	}
	groups := decodeGroups(t, body)
	if len(groups) != 1 || groups[0].ID != snap.ID || groups[0].HostOnline || len(groups[0].Members) != 1 ||
		groups[0].Members[0].Presence != "offline" {
		t.Fatalf("offline summaries = %+v", groups)
	}
	// Snapshot still loads while offline.
	if offline := env.getGroup(t, snap.ID); offline.HostOnline {
		t.Fatalf("offline snapshot = %+v", offline)
	}
}

func TestGroupMemberAndTurnAvatarIdentity(t *testing.T) {
	env := newGroupTestEnv(t)
	oldBot := testGroupBot("bot_oldie", "Oldie", "Generalist")
	newBot := testGroupBot("bot_atlas", "Atlas", "Lead")
	newBot.AvatarSprite = "at"
	newBot.AvatarAccent = "teal"
	newBot.AvatarColor = "teal"
	roomHost := env.enrollHost(t, "room-host", oldBot, newBot)
	snap := env.createRoom(t, roomHost.hostID, "Avatar room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_oldie"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_atlas"},
	)
	// A member from an old host (no sprite fields) resolves deterministically and
	// keeps its legacy shape/color.
	oldMember := findMember(snap, "bot_oldie")
	wantOld := botavatar.Resolve("", "", "orb", "ink", "Oldie", "Generalist", "bot_oldie")
	if oldMember == nil || oldMember.AvatarSprite != wantOld.Sprite || oldMember.AvatarAccent != wantOld.Accent {
		t.Fatalf("old member avatar = %+v, want %+v", oldMember, wantOld)
	}
	if oldMember.AvatarShape != "orb" || oldMember.AvatarColor != "ink" {
		t.Fatalf("old member legacy fields changed: %+v", oldMember)
	}
	// A member from a new host keeps the sprite/accent the host advertised.
	newMember := findMember(snap, "bot_atlas")
	if newMember == nil || newMember.AvatarSprite != "at" || newMember.AvatarAccent != "teal" {
		t.Fatalf("new member avatar = %+v", newMember)
	}
	// Room summaries carry the same resolved identity.
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/hosts/"+roomHost.hostID+"/groups", nil)
	if status != http.StatusOK {
		t.Fatalf("list groups: %d %s", status, body)
	}
	summaries := decodeGroups(t, body)
	if len(summaries) != 1 || len(summaries[0].Members) != 2 {
		t.Fatalf("summaries = %+v", summaries)
	}
	for _, member := range summaries[0].Members {
		if member.AvatarSprite == "" || member.AvatarAccent == "" {
			t.Fatalf("summary member missing sprite identity: %+v", member)
		}
	}
	// Turn snapshots (group transcript rows) carry the same identity.
	posted := env.post(t, snap.ID, "@Atlas check the release")
	if len(posted.Posts) != 1 || len(posted.Posts[0].Turns) != 1 {
		t.Fatalf("posted = %+v", posted.Posts)
	}
	turn := posted.Posts[0].Turns[0]
	if turn.AvatarSprite != "at" || turn.AvatarAccent != "teal" {
		t.Fatalf("turn avatar = %+v", turn)
	}
	// Adding a member later also resolves the identity.
	extra := testGroupBot("bot_extra", "Extra", "Helper")
	extra.AvatarSprite = "plus"
	extra.AvatarAccent = "cobalt"
	roomHost.mu.Lock()
	roomHost.bots[extra.ID] = extra
	roomHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/members", map[string]any{
		"hostId": roomHost.hostID, "botId": "bot_extra",
	})
	if status != http.StatusOK {
		t.Fatalf("add member: %d %s", status, body)
	}
	added := decodeGroup(t, body)
	extraMember := findMember(added, "bot_extra")
	if extraMember == nil || extraMember.AvatarSprite != "plus" || extraMember.AvatarAccent != "cobalt" {
		t.Fatalf("added member avatar = %+v", extraMember)
	}
}

func TestGroupMemberProfileSyncsWhenBotIdentityChanges(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Sync room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "@Nova report the status")
	if len(posted.Posts) != 1 || len(posted.Posts[0].Turns) != 1 {
		t.Fatalf("posted = %+v", posted.Posts)
	}
	updatedBot := protocol.BotSnapshot{
		ID: "bot_nova", Name: "Nova Prime", Role: "Chief of Staff",
		AvatarShape: "hex", AvatarColor: "clay",
		AvatarSprite: "at", AvatarAccent: "rosewood",
		Harness: "claude", PermissionMode: "ask", WorkspacePath: "/data/bots/bot_nova",
	}
	env.app.groups.syncBotProfile(context.Background(), roomHost.hostID, updatedBot)

	after := env.getGroup(t, groupID)
	member := findMember(after, "bot_nova")
	if member == nil || member.Name != "Nova Prime" || member.Role != "Chief of Staff" ||
		member.AvatarSprite != "at" || member.AvatarAccent != "rosewood" ||
		member.AvatarShape != "hex" || member.AvatarColor != "clay" {
		t.Fatalf("member after sync = %+v", member)
	}
	// Turn/reply snapshots resolve from the same member row.
	if len(after.Posts) != 1 || len(after.Posts[0].Turns) != 1 {
		t.Fatalf("posts after sync = %+v", after.Posts)
	}
	turn := after.Posts[0].Turns[0]
	if turn.AvatarSprite != "at" || turn.AvatarAccent != "rosewood" || turn.MemberName != "Nova Prime" {
		t.Fatalf("turn after sync = %+v", turn)
	}
	// Unrelated member is untouched.
	patch := findMember(after, "bot_patch")
	if patch == nil || patch.AvatarSprite != botavatar.Resolve("", "", "orb", "ink", "Patch", "Maintainer", "bot_patch").Sprite {
		t.Fatalf("patch member changed = %+v", patch)
	}
}
