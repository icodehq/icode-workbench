package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestGroupItemsMemberFilterKeepsMemberRecent8(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "items-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Builder"))
	snap := env.createRoom(t, host.hostID, "Items filter room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"})
	nova := findMember(snap, "bot_nova")
	patch := findMember(snap, "bot_patch")
	base := time.UnixMilli(1_700_000_000_000).UTC()

	// Nova has 9 finished turns, all older than Patch's 8 newest turns, so the
	// room-wide recent-8 contains none of Nova's turns.
	for index := 0; index < 9; index++ {
		postID := insertGroupPostFixture(t, env, snap.ID, int64(index+1),
			fmt.Sprintf("@Nova older finished %d", index))
		ended := base.Add(time.Duration(index) * time.Second)
		insertGroupTurnFixture(t, env, BotGroupTurn{
			ID: fmt.Sprintf("gturn_nova_old_%d", index), PostID: postID, GroupID: snap.ID,
			MemberID: nova.ID, QueueSeq: 1, Status: groupTurnCompleted, Outcome: "completed",
			ReplyText: fmt.Sprintf("nova %d", index), CreatedAt: base, UpdatedAt: ended, EndedAt: &ended,
		})
	}
	for index := 0; index < 8; index++ {
		postID := insertGroupPostFixture(t, env, snap.ID, int64(100+index),
			fmt.Sprintf("@Patch newer finished %d", index))
		ended := base.Add(time.Duration(100+index) * time.Second)
		insertGroupTurnFixture(t, env, BotGroupTurn{
			ID: fmt.Sprintf("gturn_patch_new_%d", index), PostID: postID, GroupID: snap.ID,
			MemberID: patch.ID, QueueSeq: 1, Status: groupTurnCompleted, Outcome: "completed",
			ReplyText: fmt.Sprintf("patch %d", index), CreatedAt: base, UpdatedAt: ended, EndedAt: &ended,
		})
	}

	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/items", nil)
	if status != http.StatusOK {
		t.Fatalf("items: %d %s", status, body)
	}
	var all BotGroupItemsSnapshot
	if err := json.Unmarshal(body, &all); err != nil {
		t.Fatalf("decode items: %v", err)
	}
	if len(all.Recent) != groupItemsRecentLimit {
		t.Fatalf("unfiltered recent = %d, want %d", len(all.Recent), groupItemsRecentLimit)
	}
	for _, entry := range all.Recent {
		if entry.Turn.MemberID != patch.ID {
			t.Fatalf("unfiltered recent should be Patch-only, got %+v", entry.Turn)
		}
	}

	status, body = groupHTTP(t, env, http.MethodGet,
		"/v1/groups/"+snap.ID+"/items?memberId="+url.QueryEscape(nova.ID), nil)
	if status != http.StatusOK {
		t.Fatalf("items filtered: %d %s", status, body)
	}
	var filtered BotGroupItemsSnapshot
	if err := json.Unmarshal(body, &filtered); err != nil {
		t.Fatalf("decode filtered items: %v", err)
	}
	if len(filtered.Recent) != groupItemsRecentLimit {
		t.Fatalf("nova recent = %d, want %d", len(filtered.Recent), groupItemsRecentLimit)
	}
	for _, entry := range filtered.Recent {
		if entry.Turn.MemberID != nova.ID {
			t.Fatalf("filtered recent contains %s", entry.Turn.MemberID)
		}
	}
	if filtered.Recent[0].Turn.ID != "gturn_nova_old_8" {
		t.Fatalf("newest Nova turn = %s, want gturn_nova_old_8", filtered.Recent[0].Turn.ID)
	}
	for _, entry := range filtered.Recent {
		if entry.Turn.ID == "gturn_nova_old_0" {
			t.Fatal("filtered recent included the 9th-oldest Nova turn")
		}
	}
}

func TestGroupItemsWorkerAndReportCaps(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "caps-host", testGroupBot("bot_patch", "Patch", "Builder"))
	snap := env.createRoom(t, host.hostID, "Items cap room",
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"})
	member := findMember(snap, "bot_patch")
	ctx := context.Background()
	postID := insertGroupPostFixture(t, env, snap.ID, 1, "@Patch workers")
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: "gturn_caps_1", PostID: postID, GroupID: snap.ID, MemberID: member.ID,
		QueueSeq: 1, Status: groupTurnCompleted, Outcome: "completed",
	})
	base := time.UnixMilli(1_700_000_000_000).UTC()
	longReport := strings.Repeat("x", maxWorkerReport)
	for index := 0; index < groupItemsWorkerLimit+11; index++ {
		dispatchID := fmt.Sprintf("wrk_cap_%03d", index)
		status := botDispatchCompleted
		if index < 3 {
			status = botDispatchRunning
		}
		report := "short report"
		if status == botDispatchRunning || index == groupItemsWorkerLimit+10 {
			report = longReport
		}
		updated := base.Add(time.Duration(index) * time.Second)
		if err := env.app.store.insertBotDispatch(ctx, BotDispatch{
			ID: dispatchID, BotHostID: host.hostID, BotID: "bot_patch", BotChatID: "ses_patch",
			TargetHostID: host.hostID, RepoID: "repo_1", RepoName: "Repo",
			Title: fmt.Sprintf("Worker %03d", index), Status: status, Report: report,
			CreatedAt: base, UpdatedAt: updated,
		}); err != nil {
			t.Fatalf("insert dispatch %d: %v", index, err)
		}
		if err := env.app.store.upsertBotGroupWorkerLink(ctx, BotGroupWorkerLink{
			DispatchID: dispatchID, GroupID: snap.ID, PostID: postID, TurnID: "gturn_caps_1",
			MemberID: member.ID, CreatedAt: base, UpdatedAt: updated,
		}); err != nil {
			t.Fatalf("link worker %d: %v", index, err)
		}
	}
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/items", nil)
	if status != http.StatusOK {
		t.Fatalf("items: %d %s", status, body)
	}
	var items BotGroupItemsSnapshot
	if err := json.Unmarshal(body, &items); err != nil {
		t.Fatalf("decode items: %v", err)
	}
	if len(items.Workers) != groupItemsWorkerLimit || !items.WorkersTruncated {
		t.Fatalf("workers = %d truncated=%v, want %d/true", len(items.Workers), items.WorkersTruncated, groupItemsWorkerLimit)
	}
	active := 0
	for _, entry := range items.Workers {
		if len(entry.Worker.Report) > groupWorkerReportPreviewBytes+len("…") {
			t.Fatalf("worker %s report = %d bytes, want <= %d", entry.Worker.ID, len(entry.Worker.Report), groupWorkerReportPreviewBytes+len("…"))
		}
		if isActiveGroupWorkerStatus(entry.Worker.Status) {
			active++
		}
	}
	if active != 3 {
		t.Fatalf("active workers kept = %d, want 3", active)
	}
}

func TestGroupShellTranscriptVersionAndPayloadCaps(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "shell-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Shell cap room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")

	first := env.post(t, snap.ID, "@Nova first")
	firstPostID := first.Posts[0].ID
	env.tick(t)
	firstTurn := postTurn(t, env.getGroup(t, snap.ID), firstPostID, member.ID)
	if firstTurn.Status != groupTurnRunning {
		t.Fatalf("first turn = %+v", firstTurn)
	}
	streamText := strings.Repeat("s", groupShellActiveStreamingMaxBytes*2)
	env.app.groups.opMu.Lock()
	if env.app.groups.streaming == nil {
		env.app.groups.streaming = make(map[string]string)
	}
	env.app.groups.streaming[firstTurn.ID] = streamText
	env.app.groups.opMu.Unlock()

	longPostText := "@Nova " + strings.Repeat("字", 2000)
	second := env.post(t, snap.ID, longPostText)
	secondPost := second.Posts[len(second.Posts)-1]
	env.tick(t)

	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"?shell=1", nil)
	if status != http.StatusOK {
		t.Fatalf("shell: %d %s", status, body)
	}
	shell := decodeGroup(t, body)
	if len(shell.Posts) != 0 {
		t.Fatalf("shell carried %d posts", len(shell.Posts))
	}
	if shell.TranscriptVersion == "" || shell.LatestPostSeq != secondPost.Seq {
		t.Fatalf("shell version=%q latestSeq=%d want %d", shell.TranscriptVersion, shell.LatestPostSeq, secondPost.Seq)
	}
	if len(shell.ActiveTurns) != 1 || shell.ActiveTurns[0].Turn.StreamingText == "" {
		t.Fatalf("shell active turns = %+v", shell.ActiveTurns)
	}
	if got := len(shell.ActiveTurns[0].Turn.StreamingText); got > groupShellActiveStreamingMaxBytes+len("…") {
		t.Fatalf("shell active streaming = %d bytes, want <= %d", got, groupShellActiveStreamingMaxBytes+len("…"))
	}
	if len(shell.Queue) != 1 {
		t.Fatalf("shell queue = %+v", shell.Queue)
	}
	summary := shell.Queue[0].PostSummary
	if len(summary) > groupQueueSummaryMaxBytes+len("…") || strings.Contains(summary, "字字字字字字字字") && len([]rune(summary)) > 100 {
		t.Fatalf("queue summary not clipped: %d bytes", len(summary))
	}
	if !strings.HasPrefix(summary, "@Nova ") {
		t.Fatalf("queue summary = %q", summary)
	}

	// Full room page keeps the complete post text and larger transcript
	// streaming buffer while sharing the same shell version marker.
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("room: %d %s", status, body)
	}
	room := decodeGroup(t, body)
	if room.TranscriptVersion != shell.TranscriptVersion || room.LatestPostSeq != shell.LatestPostSeq {
		t.Fatalf("room/shell version mismatch: %q/%q", room.TranscriptVersion, shell.TranscriptVersion)
	}
	var foundPost, foundTurn bool
	for _, post := range room.Posts {
		if post.ID == secondPost.ID && post.Text == longPostText {
			foundPost = true
		}
		for _, turn := range post.Turns {
			if turn.ID == firstTurn.ID {
				foundTurn = true
				if len(turn.StreamingText) < len(streamText) {
					t.Fatalf("page streaming text = %d, want %d", len(turn.StreamingText), len(streamText))
				}
			}
		}
	}
	if !foundPost || !foundTurn {
		t.Fatalf("page missing full post/turn: post=%v turn=%v", foundPost, foundTurn)
	}
	env.app.groups.opMu.Lock()
	streamAfter := env.app.groups.streaming[firstTurn.ID]
	env.app.groups.opMu.Unlock()
	if streamAfter != streamText {
		t.Fatalf("underlying streaming buffer was truncated")
	}

	// Completing the active turn changes the shell version marker.
	before := shell.TranscriptVersion
	seat := host.seatSession(snap.ID, "bot_nova")
	if seat == nil {
		t.Fatal("seat missing")
	}
	host.completeSeat(seat.ID, "done")
	env.tick(t)
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"?shell=1", nil)
	if status != http.StatusOK {
		t.Fatalf("shell after complete: %d %s", status, body)
	}
	shellAfter := decodeGroup(t, body)
	if shellAfter.TranscriptVersion == "" || shellAfter.TranscriptVersion == before {
		t.Fatalf("transcript version did not change after completion: %q", shellAfter.TranscriptVersion)
	}
}

func TestGroupDeliveryBusyFallbackMarksGroupChanged(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "delivery-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Delivery busy room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")

	first := env.post(t, snap.ID, "@Nova first")
	_ = first
	env.tick(t)
	seat := host.seatSession(snap.ID, "bot_nova")
	if seat == nil || seat.TurnState != "streaming" {
		t.Fatalf("seat not running: %+v", seat)
	}
	host.completeSeat(seat.ID, "first done")
	env.tick(t)

	host.busyReasons[seat.ID] = "busy"
	busy := env.post(t, snap.ID, "@Nova busy wake")
	busyPostID := busy.Posts[len(busy.Posts)-1].ID
	ctx := context.Background()
	turns, err := env.app.store.listBotGroupTurnsForPost(ctx, busyPostID)
	if err != nil || len(turns) != 1 {
		t.Fatalf("busy turns = %+v err=%v", turns, err)
	}
	turn := turns[0]
	if turn.Status != groupTurnQueued {
		// If the post handler already attempted delivery, finish with a clean
		// queued state before the explicit call below.
		if err := env.app.store.markBotGroupTurnQueued(ctx, turn.ID, time.Now().UTC()); err != nil {
			t.Fatalf("reset queued: %v", err)
		}
	}
	env.app.groups.hub.flush()
	frames, unsubscribe := env.app.groups.hub.subscribe(8)
	defer unsubscribe()

	group, err := env.app.store.getBotGroup(ctx, snap.ID)
	if err != nil {
		t.Fatal(err)
	}
	storedMember, err := env.app.store.getBotGroupMember(ctx, member.ID)
	if err != nil {
		t.Fatal(err)
	}
	post, err := env.app.store.getBotGroupPost(ctx, busyPostID)
	if err != nil {
		t.Fatal(err)
	}
	hosts := env.app.groups.hostMap(ctx)
	env.app.groups.opMu.Lock()
	delivered := env.app.groups.deliverGroupTurnLocked(ctx, group, storedMember, post, turn, hosts)
	env.app.groups.opMu.Unlock()
	if delivered {
		t.Fatal("busy wake unexpectedly delivered")
	}
	env.app.groups.hub.flush()

	stored, err := env.app.store.getBotGroupTurn(ctx, turn.ID)
	if err != nil || stored.Status != groupTurnQueued {
		t.Fatalf("busy fallback turn = %+v err=%v", stored, err)
	}
	sawGroupChanged := false
	for index := 0; index < 8 && !sawGroupChanged; index++ {
		select {
		case frame := <-frames:
			var decoded map[string]any
			if err := json.Unmarshal(frame, &decoded); err != nil {
				t.Fatalf("decode frame: %v (%s)", err, frame)
			}
			if decoded["type"] == "group.changed" && decoded["groupId"] == snap.ID {
				sawGroupChanged = true
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for group.changed after busy fallback")
		}
	}
	if !sawGroupChanged {
		t.Fatal("busy fallback did not emit group.changed")
	}
}

func TestGroupItemsRecentReplyPreviewCap(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "reply-cap-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Recent reply cap room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")
	longReply := strings.Repeat("字", 5000)
	postID := insertGroupPostFixture(t, env, snap.ID, 1, "@Nova long reply")
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: "gturn_long_reply", PostID: postID, GroupID: snap.ID, MemberID: member.ID,
		QueueSeq: 1, Status: groupTurnCompleted, Outcome: "completed",
		ReplyText: longReply,
	})
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/items", nil)
	if status != http.StatusOK {
		t.Fatalf("items: %d %s", status, body)
	}
	var items BotGroupItemsSnapshot
	if err := json.Unmarshal(body, &items); err != nil {
		t.Fatalf("decode items: %v", err)
	}
	if len(items.Recent) != 1 {
		t.Fatalf("items recent = %+v", items.Recent)
	}
	preview := items.Recent[0].Turn.ReplyText
	if len(preview) > groupItemsRecentReplyPreviewBytes+len("…") || !strings.HasSuffix(preview, "…") {
		t.Fatalf("recent reply preview = %d bytes, want <= %d with ellipsis", len(preview), groupItemsRecentReplyPreviewBytes+len("…"))
	}
	if !strings.HasPrefix(preview, "字字字") {
		t.Fatalf("recent reply preview corrupted: %q", preview[:min(len(preview), 20)])
	}
	// The transcript page and stored turn keep the complete reply.
	room := env.getGroup(t, snap.ID)
	if len(room.Posts) != 1 || room.Posts[0].Turns[0].ReplyText != longReply {
		t.Fatalf("room page reply text truncated: %d", len(room.Posts[0].Turns[0].ReplyText))
	}
	stored, err := env.app.store.getBotGroupTurn(context.Background(), "gturn_long_reply")
	if err != nil || stored.ReplyText != longReply {
		t.Fatalf("stored reply changed: %d err=%v", len(stored.ReplyText), err)
	}
}
