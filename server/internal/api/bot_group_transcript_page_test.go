package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func insertGroupPostFixture(t *testing.T, env *groupTestEnv, groupID string, seq int64, text string) string {
	t.Helper()
	post := BotGroupPost{
		ID: fmt.Sprintf("gpost_page_%s_%d", groupID, seq), GroupID: groupID, Seq: seq,
		Text: text, CreatedAt: time.UnixMilli(1_700_000_000_000 + seq).UTC(),
	}
	if err := env.app.store.insertBotGroupPost(context.Background(), post); err != nil {
		t.Fatalf("insert post %d: %v", seq, err)
	}
	return post.ID
}

func insertGroupTurnFixture(t *testing.T, env *groupTestEnv, turn BotGroupTurn) {
	t.Helper()
	if turn.TriggerKind == "" {
		turn.TriggerKind = groupTriggerMention
	}
	if turn.Attempt == 0 {
		turn.Attempt = 1
	}
	if turn.CreatedAt.IsZero() {
		turn.CreatedAt = time.UnixMilli(1_700_000_000_000).UTC()
	}
	if turn.UpdatedAt.IsZero() {
		turn.UpdatedAt = turn.CreatedAt
	}
	if err := env.app.store.insertBotGroupTurn(context.Background(), turn); err != nil {
		t.Fatalf("insert turn %s: %v", turn.ID, err)
	}
}

func TestGroupRoomPageBudgetAndPagination(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Page budget room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")

	const postCount = 40
	bigText := strings.Repeat("字", 33_000) // ~99 KB of JSON text per post
	for seq := int64(1); seq <= postCount; seq++ {
		postID := insertGroupPostFixture(t, env, snap.ID, seq, fmt.Sprintf("%s #%d", bigText, seq))
		frozen := ""
		if seq == postCount {
			frozen = `{"items":[{"ordinal":1,"turnId":"trn_frozen_page","kind":"message.completed","payload":{"messageId":"m1","text":"FROZEN_SECRET_PAGE"}}]}`
		}
		insertGroupTurnFixture(t, env, BotGroupTurn{
			ID: fmt.Sprintf("gturn_page_%d", seq), PostID: postID, GroupID: snap.ID,
			MemberID: member.ID, QueueSeq: 1, Status: groupTurnCompleted,
			ReplyText: fmt.Sprintf("reply #%d", seq), Outcome: "completed",
			FrozenJSON: frozen,
		})
	}

	status, raw := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get room: %d %s", status, raw)
	}
	if strings.Contains(string(raw), `"frozen"`) || strings.Contains(string(raw), "FROZEN_SECRET_PAGE") {
		t.Fatal("room snapshot embedded frozen turn rows")
	}
	var rawEnvelope struct {
		Group map[string]json.RawMessage `json:"group"`
	}
	if err := json.Unmarshal(raw, &rawEnvelope); err != nil {
		t.Fatalf("decode raw snapshot: %v", err)
	}
	if _, ok := rawEnvelope.Group["files"]; ok {
		t.Fatal("room snapshot still carries files")
	}
	newest := decodeGroup(t, raw)
	if newest.HasEarlier != true {
		t.Fatal("latest page should report earlier posts")
	}
	if len(newest.Posts) == 0 || newest.Posts[len(newest.Posts)-1].Seq != postCount {
		t.Fatalf("latest page missing newest post: %+v", newest.Posts)
	}
	if got := groupJSONBytes(newest.Posts); got > groupPageByteBudget {
		t.Fatalf("latest page posts = %d bytes, want <= %d", got, groupPageByteBudget)
	}
	if newest.BeforeSequence != newest.Posts[0].Seq {
		t.Fatalf("beforeSequence = %d, want first seq %d", newest.BeforeSequence, newest.Posts[0].Seq)
	}
	for _, post := range newest.Posts {
		for _, turn := range post.Turns {
			if !strings.HasPrefix(turn.ReplyText, "reply #") {
				t.Fatalf("page reply text truncated: %q", turn.ReplyText)
			}
		}
	}

	// Walk backwards with beforeSequence; every page is bounded and the walk
	// reaches every post exactly once, in order.
	var pages []BotGroupTranscriptPage
	page := BotGroupTranscriptPage{Posts: newest.Posts, HasEarlier: newest.HasEarlier, BeforeSequence: newest.BeforeSequence}
	pages = append(pages, page)
	for page.HasEarlier && len(pages) < 100 {
		next := env.transcriptPage(t, snap.ID, page.BeforeSequence, 40)
		if len(next.Posts) == 0 {
			t.Fatalf("page %d is empty while hasEarlier is true", len(pages))
		}
		if got := groupJSONBytes(next.Posts); got > groupPageByteBudget {
			t.Fatalf("older page posts = %d bytes, want <= %d", got, groupPageByteBudget)
		}
		if next.Posts[len(next.Posts)-1].Seq >= page.BeforeSequence {
			t.Fatalf("older page crosses cursor: last=%d cursor=%d", next.Posts[len(next.Posts)-1].Seq, page.BeforeSequence)
		}
		pages = append(pages, next)
		page = next
	}
	if page.HasEarlier {
		t.Fatal("pagination did not terminate")
	}
	var seen []int64
	for index := len(pages) - 1; index >= 0; index-- {
		for _, post := range pages[index].Posts {
			seen = append(seen, post.Seq)
		}
	}
	if len(seen) != postCount {
		t.Fatalf("paged %d posts, want %d", len(seen), postCount)
	}
	for index, seq := range seen {
		if seq != int64(index+1) {
			t.Fatalf("paged seq[%d] = %d, want %d", index, seq, index+1)
		}
	}
	// Transcript responses never embed frozen rows either.
	_, transcriptRaw := groupHTTP(t, env, http.MethodGet,
		"/v1/groups/"+snap.ID+"/transcript?beforeSequence=20&limit=10", nil)
	if strings.Contains(string(transcriptRaw), `"frozen"`) || strings.Contains(string(transcriptRaw), "FROZEN_SECRET_PAGE") {
		t.Fatal("transcript page embedded frozen rows")
	}

	// A single newest post larger than the budget is still sent, alone.
	oversizePostID := insertGroupPostFixture(t, env, snap.ID, postCount+1, "newest")
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: "gturn_page_oversize", PostID: oversizePostID, GroupID: snap.ID,
		MemberID: member.ID, QueueSeq: 1, Status: groupTurnCompleted,
		ReplyText: strings.Repeat("字", 400_000), Outcome: "completed",
	})
	oversize := env.getGroup(t, snap.ID)
	if len(oversize.Posts) != 1 || oversize.Posts[0].Seq != postCount+1 || !oversize.HasEarlier {
		t.Fatalf("oversize latest page = %d posts, first=%+v hasEarlier=%v",
			len(oversize.Posts), oversize.Posts, oversize.HasEarlier)
	}
	if got := groupJSONBytes(oversize.Posts); got <= groupPageByteBudget {
		t.Fatalf("oversize newest post unexpectedly fit budget: %d", got)
	}
	earlier := env.transcriptPage(t, snap.ID, oversize.Posts[0].Seq, 40)
	if len(earlier.Posts) == 0 || earlier.Posts[len(earlier.Posts)-1].Seq >= postCount+1 {
		t.Fatalf("earlier page after oversize post = %+v", earlier.Posts)
	}
	if got := groupJSONBytes(earlier.Posts); got > groupPageByteBudget {
		t.Fatalf("earlier page after oversize = %d bytes, want <= %d", got, groupPageByteBudget)
	}

	// Turn rows are fetched lazily and keep the 512 KB frozen cap behavior.
	frozen := env.turnRows(t, snap.ID, fmt.Sprintf("gturn_page_%d", postCount))
	if frozen == nil || len(frozen.Items) != 1 || frozen.Items[0].Kind != "message.completed" {
		t.Fatalf("frozen rows = %+v", frozen)
	}
	emptyRows := env.turnRows(t, snap.ID, "gturn_page_1")
	if emptyRows != nil {
		t.Fatalf("turn without frozen returned rows: %+v", emptyRows)
	}
}

func TestGroupShellCrossPageQueueActivePendingAndLazyIndexes(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
		testGroupBot("bot_scribe", "Scribe", "Writer"),
	)
	snap := env.createRoom(t, host.hostID, "Cross page room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"},
		map[string]string{"hostId": host.hostID, "botId": "bot_scribe"},
	)
	nova := findMember(snap, "bot_nova")
	patch := findMember(snap, "bot_patch")
	scribe := findMember(snap, "bot_scribe")
	ctx := context.Background()

	// Old post queue/active/pending turns that will fall out of the latest page.
	oldQueuePost := insertGroupPostFixture(t, env, snap.ID, 1, "@Nova old queued post")
	oldQueueTurn := "gturn_old_queue"
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: oldQueueTurn, PostID: oldQueuePost, GroupID: snap.ID, MemberID: nova.ID,
		QueueSeq: 1, Status: groupTurnQueued, QueueText: "queued old text",
	})
	oldActivePost := insertGroupPostFixture(t, env, snap.ID, 2, "@Patch old active post")
	oldActiveTurn := "gturn_old_active"
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: oldActiveTurn, PostID: oldActivePost, GroupID: snap.ID, MemberID: patch.ID,
		QueueSeq: 1, Status: groupTurnRunning, HostTurnID: "trn_old_active",
		StartedAt: timePtrFixture(time.UnixMilli(1_700_000_000_000).UTC()),
	})
	oldPendingPost := insertGroupPostFixture(t, env, snap.ID, 3, "@Nova old waiting post")
	oldPendingTurn := "gturn_old_pending"
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: oldPendingTurn, PostID: oldPendingPost, GroupID: snap.ID, MemberID: nova.ID,
		QueueSeq: 2, Status: groupTurnWaiting, HostTurnID: "trn_old_pending",
		PendingRequest: `{"requestId":"req_old","turnId":"trn_old_pending","kind":"permission","payload":{"tool":"Bash"}}`,
	})
	oldScribePost := insertGroupPostFixture(t, env, snap.ID, 4, "@Scribe old queued post")
	oldScribeTurn := "gturn_old_scribe"
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: oldScribeTurn, PostID: oldScribePost, GroupID: snap.ID, MemberID: scribe.ID,
		QueueSeq: 1, Status: groupTurnQueued,
	})

	// Fill the latest page with enough big posts to push seq 1-4 out.
	bigText := strings.Repeat("字", 12_000) // ~36 KB each
	for seq := int64(5); seq <= 60; seq++ {
		postID := insertGroupPostFixture(t, env, snap.ID, seq, fmt.Sprintf("%s #%d", bigText, seq))
		insertGroupTurnFixture(t, env, BotGroupTurn{
			ID: fmt.Sprintf("gturn_fill_%d", seq), PostID: postID, GroupID: snap.ID,
			MemberID: patch.ID, QueueSeq: 1, Status: groupTurnCompleted,
			ReplyText: "filled", Outcome: "completed",
			EndedAt: timePtrFixture(time.UnixMilli(1_700_000_000_000 + seq*1000).UTC()),
		})
	}

	status, raw := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("get room: %d %s", status, raw)
	}
	shell := decodeGroup(t, raw)
	if len(shell.Posts) == 0 || shell.Posts[0].Seq <= 4 {
		t.Fatalf("latest page still contains old posts: first=%+v", shell.Posts[0])
	}
	if got := groupJSONBytes(shell.Posts); got > groupPageByteBudget {
		t.Fatalf("shell posts = %d bytes, want <= %d", got, groupPageByteBudget)
	}
	// Queue is complete across the room.
	queueByID := make(map[string]BotGroupQueuedTurnSnapshot)
	for _, entry := range shell.Queue {
		queueByID[entry.Turn.ID] = entry
	}
	oldQueued, ok := queueByID[oldQueueTurn]
	if !ok || oldQueued.PostSeq != 1 || oldQueued.Turn.QueueText != "queued old text" ||
		!strings.Contains(oldQueued.PostSummary, "old queued post") {
		t.Fatalf("old queued turn missing from shell queue: %+v", shell.Queue)
	}
	if queuedScribe, ok := queueByID[oldScribeTurn]; !ok || queuedScribe.PostSeq != 4 {
		t.Fatalf("scribe queued turn missing from shell queue: %+v", shell.Queue)
	}
	// Active and pending state is complete across the room.
	activeByID := make(map[string]BotGroupActiveTurnSnapshot)
	for _, entry := range shell.ActiveTurns {
		activeByID[entry.Turn.ID] = entry
	}
	if entry, ok := activeByID[oldActiveTurn]; !ok || entry.PostSeq != 2 || entry.Turn.Status != groupTurnRunning {
		t.Fatalf("old active turn missing: %+v", shell.ActiveTurns)
	}
	if entry, ok := activeByID[oldPendingTurn]; !ok || entry.PostSeq != 3 || entry.Turn.PendingRequest == nil {
		t.Fatalf("old waiting turn missing: %+v", shell.ActiveTurns)
	}
	if len(shell.PendingRequests) != 1 || shell.PendingRequests[0].Request.RequestID != "req_old" ||
		shell.PendingRequests[0].PostID != oldPendingPost {
		t.Fatalf("pending requests = %+v", shell.PendingRequests)
	}
	if novaMember := findMember(shell, "bot_nova"); novaMember == nil || novaMember.Presence != "needs" {
		t.Fatalf("nova presence = %+v", novaMember)
	}
	if patchMember := findMember(shell, "bot_patch"); patchMember == nil || patchMember.Presence != "working" {
		t.Fatalf("patch presence = %+v", patchMember)
	}

	// Shell-only variant omits the page but keeps cross-page state.
	status, shellRaw := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"?shell=1", nil)
	if status != http.StatusOK {
		t.Fatalf("shell-only: %d %s", status, shellRaw)
	}
	shellOnly := decodeGroup(t, shellRaw)
	if len(shellOnly.Posts) != 0 || len(shellOnly.Queue) != len(shell.Queue) ||
		len(shellOnly.ActiveTurns) != len(shell.ActiveTurns) || len(shellOnly.PendingRequests) != 1 {
		t.Fatalf("shell-only response = %+v", shellOnly)
	}

	// Queue operations work on old-post turns and mutation responses stay bounded.
	status, body := groupHTTP(t, env, http.MethodPatch,
		"/v1/groups/"+snap.ID+"/turns/"+oldQueueTurn+"/queue", map[string]any{"text": "@Nova edited old queue"})
	if status != http.StatusOK {
		t.Fatalf("edit old queue: %d %s", status, body)
	}
	edited := decodeGroup(t, body)
	if got := groupJSONBytes(edited.Posts); got > groupPageByteBudget {
		t.Fatalf("edit response posts = %d bytes, want <= %d", got, groupPageByteBudget)
	}
	editedEntry, ok := queuedEntryByID(edited.Queue, oldQueueTurn)
	if !ok || editedEntry.Turn.QueueText != "@Nova edited old queue" {
		t.Fatalf("edited old queue entry = %+v", edited.Queue)
	}
	status, body = groupHTTP(t, env, http.MethodDelete,
		"/v1/groups/"+snap.ID+"/turns/"+oldQueueTurn+"/queue", nil)
	if status != http.StatusOK {
		t.Fatalf("delete old queue: %d %s", status, body)
	}
	deleted := decodeGroup(t, body)
	if _, ok := queuedEntryByID(deleted.Queue, oldQueueTurn); ok {
		t.Fatalf("deleted old queue turn still in queue: %+v", deleted.Queue)
	}
	if got := groupJSONBytes(deleted.Posts); got > groupPageByteBudget {
		t.Fatalf("delete response posts = %d bytes, want <= %d", got, groupPageByteBudget)
	}
	status, body = groupHTTP(t, env, http.MethodPost,
		"/v1/groups/"+snap.ID+"/turns/"+oldScribeTurn+"/send-now", nil)
	if status != http.StatusOK {
		t.Fatalf("send-now old queue: %d %s", status, body)
	}
	sent := decodeGroup(t, body)
	if got := groupJSONBytes(sent.Posts); got > groupPageByteBudget {
		t.Fatalf("send-now response posts = %d bytes, want <= %d", got, groupPageByteBudget)
	}
	if _, ok := queuedEntryByID(sent.Queue, oldScribeTurn); ok {
		t.Fatalf("sent-now turn still queued: %+v", sent.Queue)
	}
	foundActive := false
	for _, entry := range sent.ActiveTurns {
		if entry.Turn.ID == oldScribeTurn {
			foundActive = true
		}
	}
	if !foundActive {
		t.Fatalf("sent-now turn not in activeTurns: %+v", sent.ActiveTurns)
	}

	// A new post response is a bounded latest page too.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+snap.ID+"/posts",
		map[string]any{"text": "@Nova newest post"})
	if status != http.StatusOK {
		t.Fatalf("post: %d %s", status, body)
	}
	posted := decodeGroup(t, body)
	if got := groupJSONBytes(posted.Posts); got > groupPageByteBudget {
		t.Fatalf("post response posts = %d bytes, want <= %d", got, groupPageByteBudget)
	}
	if len(posted.Posts) == 0 || posted.Posts[len(posted.Posts)-1].Text != "@Nova newest post" || !posted.HasEarlier {
		t.Fatalf("post response page = %d posts hasEarlier=%v", len(posted.Posts), posted.HasEarlier)
	}

	// File index is paginated and no longer part of the room shell.
	for _, path := range []string{"notes/a.md", "notes/b.md", "notes/c.md"} {
		if err := env.app.store.upsertBotGroupFileIndex(ctx, BotGroupFileEntry{
			GroupID: snap.ID, MemberID: nova.ID, WorkspaceKind: "group",
			HostID: host.hostID, BotID: "bot_nova", Path: path, Change: "created",
			UpdatedAt: time.UnixMilli(1_700_000_000_000).UTC(),
		}); err != nil {
			t.Fatalf("upsert file: %v", err)
		}
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/file-index?limit=2", nil)
	if status != http.StatusOK {
		t.Fatalf("file index page 1: %d %s", status, body)
	}
	var indexPage BotGroupFileIndexSnapshot
	if err := json.Unmarshal(body, &indexPage); err != nil {
		t.Fatalf("decode file index: %v", err)
	}
	if len(indexPage.Files) != 2 || !indexPage.HasMore {
		t.Fatalf("file index page 1 = %+v", indexPage)
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/file-index?limit=2&offset=2", nil)
	if status != http.StatusOK {
		t.Fatalf("file index page 2: %d %s", status, body)
	}
	var indexPage2 BotGroupFileIndexSnapshot
	if err := json.Unmarshal(body, &indexPage2); err != nil {
		t.Fatalf("decode file index page 2: %v", err)
	}
	if len(indexPage2.Files) != 1 || indexPage2.HasMore || indexPage2.Files[0].Path != "notes/c.md" {
		t.Fatalf("file index page 2 = %+v", indexPage2)
	}

	// Items returns room-wide workers (including links to old turns) and the
	// recent 8 finished turns.
	if err := env.app.store.insertBotDispatch(ctx, BotDispatch{
		ID: "wrk_items_1", BotHostID: host.hostID, BotID: "bot_patch", BotChatID: "ses_patch",
		TargetHostID: host.hostID, RepoID: "repo_1", RepoName: "Repo",
		Title: "Old worker", Status: botDispatchRunning,
		CreatedAt: time.UnixMilli(1_700_000_000_000).UTC(),
		UpdatedAt: time.UnixMilli(1_700_000_005_000).UTC(),
	}); err != nil {
		t.Fatalf("insert dispatch: %v", err)
	}
	if err := env.app.store.upsertBotGroupWorkerLink(ctx, BotGroupWorkerLink{
		DispatchID: "wrk_items_1", GroupID: snap.ID, PostID: oldActivePost,
		TurnID: oldActiveTurn, MemberID: patch.ID,
		CreatedAt: time.UnixMilli(1_700_000_000_000).UTC(),
		UpdatedAt: time.UnixMilli(1_700_000_005_000).UTC(),
	}); err != nil {
		t.Fatalf("insert worker link: %v", err)
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/items", nil)
	if status != http.StatusOK {
		t.Fatalf("items: %d %s", status, body)
	}
	var items BotGroupItemsSnapshot
	if err := json.Unmarshal(body, &items); err != nil {
		t.Fatalf("decode items: %v", err)
	}
	if len(items.Workers) != 1 || items.Workers[0].Worker.ID != "wrk_items_1" ||
		items.Workers[0].MemberID != patch.ID || items.Workers[0].MemberName != "Patch" {
		t.Fatalf("items workers = %+v", items.Workers)
	}
	if len(items.Recent) != groupItemsRecentLimit {
		t.Fatalf("items recent = %d, want %d", len(items.Recent), groupItemsRecentLimit)
	}
	if items.Recent[0].Turn.PostID == "" || items.Recent[0].PostSummary == "" {
		t.Fatalf("items recent entry = %+v", items.Recent[0])
	}
}

func timePtrFixture(value time.Time) *time.Time { return &value }

func queuedEntryByID(entries []BotGroupQueuedTurnSnapshot, turnID string) (BotGroupQueuedTurnSnapshot, bool) {
	for _, entry := range entries {
		if entry.Turn.ID == turnID {
			return entry, true
		}
	}
	return BotGroupQueuedTurnSnapshot{}, false
}

func TestGroupTurnRowsNotFoundAndTranscriptValidation(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Rows room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	other := env.createRoom(t, host.hostID, "Other rows room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	member := findMember(snap, "bot_nova")
	postA := insertGroupPostFixture(t, env, snap.ID, 1, "@Nova hello")
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: "gturn_rows_a", PostID: postA, GroupID: snap.ID, MemberID: member.ID,
		QueueSeq: 1, Status: groupTurnCompleted, Outcome: "completed",
	})
	postB := insertGroupPostFixture(t, env, other.ID, 1, "@Nova other")
	insertGroupTurnFixture(t, env, BotGroupTurn{
		ID: "gturn_rows_b", PostID: postB, GroupID: other.ID, MemberID: member.ID,
		QueueSeq: 1, Status: groupTurnCompleted, Outcome: "completed",
	})

	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/turns/gturn_rows_a/rows", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"frozen":null`) {
		t.Fatalf("rows without frozen = %d %s", status, body)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/turns/gturn_missing/rows", nil)
	if status != http.StatusNotFound {
		t.Fatalf("missing turn rows status = %d", status)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/turns/gturn_rows_b/rows", nil)
	if status != http.StatusNotFound {
		t.Fatalf("cross-room turn rows status = %d", status)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/grp_missing/transcript", nil)
	if status != http.StatusNotFound {
		t.Fatalf("missing group transcript status = %d", status)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/transcript?beforeSequence=abc", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("bad beforeSequence status = %d", status)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/transcript?limit=-1", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("bad limit status = %d", status)
	}
	status, _ = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/file-index?offset=nope", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("bad file-index offset status = %d", status)
	}
}

func TestGroupDeliveryMarksGroupChangedWhenTurnStarts(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, host.hostID, "Delivery event room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"})
	posted := env.post(t, snap.ID, "@Nova start")
	postID := posted.Posts[0].ID
	ctx := context.Background()

	// Drain the marks created by create/post so only the delivery transition
	// can mark the room again.
	env.app.groups.hub.flush()
	frames, unsubscribe := env.app.groups.hub.subscribe(8)
	defer unsubscribe()

	group, err := env.app.store.getBotGroup(ctx, snap.ID)
	if err != nil {
		t.Fatal(err)
	}
	member, err := env.app.store.getBotGroupMember(ctx, findMember(snap, "bot_nova").ID)
	if err != nil {
		t.Fatal(err)
	}
	post, err := env.app.store.getBotGroupPost(ctx, postID)
	if err != nil {
		t.Fatal(err)
	}
	turns, err := env.app.store.listBotGroupTurnsForPost(ctx, postID)
	if err != nil || len(turns) != 1 {
		t.Fatalf("turns = %+v err=%v", turns, err)
	}
	hosts := env.app.groups.hostMap(ctx)
	env.app.groups.opMu.Lock()
	delivered := env.app.groups.deliverGroupTurnLocked(ctx, group, member, post, turns[0], hosts)
	env.app.groups.opMu.Unlock()
	if !delivered {
		t.Fatal("deliverGroupTurnLocked returned false")
	}
	stored, err := env.app.store.getBotGroupTurn(ctx, turns[0].ID)
	if err != nil || stored.Status != groupTurnRunning {
		t.Fatalf("stored turn = %+v err=%v", stored, err)
	}
	env.app.groups.hub.flush()

	sawGroupChanged := false
	for index := 0; index < 4 && !sawGroupChanged; index++ {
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
			t.Fatalf("timed out waiting for group.changed frame")
		}
	}
	if !sawGroupChanged {
		t.Fatal("queued→running delivery did not emit group.changed")
	}
}

func TestGroupFileIndexPageExcludesRemovedBotSeatFiles(t *testing.T) {
	env := newGroupTestEnv(t)
	host := env.enrollHost(t, "file-index-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Builder"))
	snap := env.createRoom(t, host.hostID, "File index room",
		map[string]string{"hostId": host.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": host.hostID, "botId": "bot_patch"})
	nova := findMember(snap, "bot_nova")
	patch := findMember(snap, "bot_patch")
	now := time.UnixMilli(1_700_000_000_000).UTC()
	for _, entry := range []BotGroupFileEntry{
		{GroupID: snap.ID, MemberID: nova.ID, WorkspaceKind: "group", HostID: host.hostID,
			BotID: "bot_nova", Path: "notes/shared.md", Change: "created", UpdatedAt: now},
		{GroupID: snap.ID, MemberID: patch.ID, WorkspaceKind: "group", HostID: host.hostID,
			BotID: "bot_patch", Path: "notes/patch-group.md", Change: "created", UpdatedAt: now},
		{GroupID: snap.ID, MemberID: patch.ID, WorkspaceKind: "bot", HostID: host.hostID,
			BotID: "bot_patch", Path: "notes/patch-seat.md", Change: "created", UpdatedAt: now},
	} {
		if err := env.app.store.upsertBotGroupFileIndex(context.Background(), entry); err != nil {
			t.Fatalf("upsert file %s: %v", entry.Path, err)
		}
	}
	if err := env.app.store.markBotGroupMemberRemoved(context.Background(), patch.ID, now); err != nil {
		t.Fatalf("remove member: %v", err)
	}
	status, body := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/file-index?limit=1", nil)
	if status != http.StatusOK {
		t.Fatalf("file index page 1: %d %s", status, body)
	}
	var page1 BotGroupFileIndexSnapshot
	if err := json.Unmarshal(body, &page1); err != nil {
		t.Fatalf("decode file index page 1: %v", err)
	}
	if len(page1.Files) != 1 || page1.Files[0].Path != "notes/patch-group.md" || !page1.HasMore {
		t.Fatalf("file index page 1 = %+v", page1)
	}
	status, body = groupHTTP(t, env, http.MethodGet, "/v1/groups/"+snap.ID+"/file-index?limit=1&offset=1", nil)
	if status != http.StatusOK {
		t.Fatalf("file index page 2: %d %s", status, body)
	}
	var page2 BotGroupFileIndexSnapshot
	if err := json.Unmarshal(body, &page2); err != nil {
		t.Fatalf("decode file index page 2: %v", err)
	}
	if len(page2.Files) != 1 || page2.Files[0].Path != "notes/shared.md" || page2.HasMore {
		t.Fatalf("file index page 2 = %+v", page2)
	}
}
