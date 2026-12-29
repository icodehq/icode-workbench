package api

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestGroupWorkerLinksCardAndReportTurn(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Worker flow room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	posted := env.post(t, snap.ID, "Start the prototype worker")
	postID := posted.Posts[0].ID
	env.tick(t)
	seat := roomHost.seatSession(snap.ID, "bot_nova")
	if seat == nil {
		t.Fatal("nova seat missing")
	}
	ctx := context.Background()
	link, ok, err := env.app.store.findActiveGroupTurnForSession(ctx, seat.ID)
	if err != nil || !ok {
		t.Fatalf("active group turn link = %+v ok=%v err=%v", link, ok, err)
	}
	if link.GroupID != snap.ID || link.PostID != postID || link.TurnID == "" {
		t.Fatalf("active group turn link = %+v", link)
	}

	var minted protocol.BotCLITokenResult
	if err := env.conns[roomHost.hostID].Call(ctx, protocol.MethodHostBotCLIToken,
		protocol.BotCLITokenParams{BotID: "bot_nova", ChatID: seat.ID}, &minted); err != nil {
		t.Fatalf("mint bot token: %v", err)
	}
	status, body := botCLIHTTP(t, env.server, minted.Token, http.MethodPost, "/v1/bot/workers", map[string]any{
		"hostId": roomHost.hostID, "repoId": "repo_1",
		"title": "IT-003 prototype", "prompt": "Build the prototype.",
	})
	if status != http.StatusOK {
		t.Fatalf("start worker: %d %s", status, body)
	}
	started := decodeWorker(t, body)
	if started.Status != botDispatchRunning || started.WorktreeID != "wt_group_worker" ||
		started.SessionID != "ses_group_worker" {
		t.Fatalf("started worker = %+v", started)
	}
	storedLink, linked, err := env.app.store.getBotGroupWorkerLink(ctx, started.ID)
	if err != nil || !linked {
		t.Fatalf("worker link = %+v linked=%v err=%v", storedLink, linked, err)
	}
	if storedLink.GroupID != snap.ID || storedLink.PostID != postID || storedLink.TurnID != link.TurnID ||
		storedLink.MemberID != link.MemberID {
		t.Fatalf("worker link = %+v, want turn %s post %s", storedLink, link.TurnID, postID)
	}
	dispatch, err := env.app.store.getBotDispatch(ctx, started.ID)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()

	withWorker := env.getGroup(t, snap.ID)
	post := findPost(withWorker, postID)
	if post == nil || len(post.Turns) != 1 || len(post.Turns[0].Workers) != 1 {
		t.Fatalf("turn with worker = %+v", post)
	}
	worker := post.Turns[0].Workers[0]
	if worker.ID != dispatch.ID || worker.Title != dispatch.Title ||
		worker.Status != botDispatchRunning || worker.Branch != dispatch.Branch ||
		worker.WorktreeID != dispatch.WorktreeID || worker.SessionID != dispatch.SessionID {
		t.Fatalf("worker card = %+v", worker)
	}

	roomHost.completeSeat(seat.ID, "Started the worker.")
	env.tick(t)
	if _, err := env.app.store.finishBotDispatch(ctx, dispatch.ID, botDispatchCompleted,
		"Prototype committed as 9a372dc.", "", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	mail := BotMail{
		ID: "mail_group_flow", DispatchID: dispatch.ID, BotHostID: roomHost.hostID,
		BotID: "bot_nova", ChatID: seat.ID, Kind: "worker_completed",
		Body:  "[Worker report]\nWorker: " + dispatch.ID + " — " + dispatch.Title + "\nStatus: completed\n\nPrototype committed as 9a372dc.",
		State: botMailPending, CreatedAt: now.Add(time.Minute),
	}
	if err := env.app.store.insertBotMail(ctx, mail); err != nil {
		t.Fatal(err)
	}
	env.app.dispatches.deliverPendingMail(ctx)
	if wakes := roomHost.wakeCount(); wakes != 1 {
		t.Fatalf("worker mail woke the private seat directly (%d wakes); want a queued group turn", wakes)
	}
	pending, err := env.app.store.listPendingBotMail(ctx, 10)
	if err != nil || len(pending) != 0 {
		t.Fatalf("pending mail after group delivery = %+v err=%v", pending, err)
	}
	afterMail := env.getGroup(t, snap.ID)
	post = findPost(afterMail, postID)
	if post == nil || len(post.Turns) != 2 {
		t.Fatalf("post after worker report = %+v", post)
	}
	reportTurn := post.Turns[1]
	if reportTurn.Status != groupTurnQueued || reportTurn.TriggerKind != groupTriggerWorkerReport ||
		reportTurn.DispatchID != dispatch.ID || reportTurn.ParentTurnID != "" || reportTurn.Handoff {
		t.Fatalf("worker report turn = %+v", reportTurn)
	}

	env.tick(t)
	wake := roomHost.lastWake()
	for _, want := range []string{
		"Worker update", dispatch.ID, dispatch.Title,
		"Status: completed", "Prototype committed as 9a372dc.",
		"one short line", "do not repeat the full worker report",
	} {
		if !strings.Contains(wake.Text, want) {
			t.Fatalf("worker report prompt missing %q:\n%s", want, wake.Text)
		}
	}
	roomHost.completeSeat(seat.ID, "Worker finished; prototype is ready for your check.")
	env.tick(t)
	final := env.getGroup(t, snap.ID)
	post = findPost(final, postID)
	if post == nil || len(post.Turns) != 2 || post.Turns[1].Status != groupTurnCompleted {
		t.Fatalf("final post = %+v", post)
	}
	if len(post.Turns[0].Workers) != 1 || post.Turns[0].Workers[0].Status != botDispatchCompleted ||
		!strings.Contains(post.Turns[0].Workers[0].Report, "9a372dc") {
		t.Fatalf("completed worker card = %+v", post.Turns[0].Workers)
	}
}

func TestGroupProviderErrorReplyFailsTurn(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Provider error room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	posted := env.post(t, snap.ID, "Check the prototype")
	postID := posted.Posts[0].ID
	env.tick(t)
	seat := roomHost.seatSession(snap.ID, "bot_nova")
	if seat == nil {
		t.Fatal("nova seat missing")
	}
	roomHost.completeSeat(seat.ID, "API Error: 402 Insufficient Balance (request_id: req_123)")
	env.tick(t)
	updated := env.getGroup(t, snap.ID)
	post := findPost(updated, postID)
	if post == nil || len(post.Turns) != 1 {
		t.Fatalf("provider error post = %+v", post)
	}
	turn := post.Turns[0]
	if turn.Status != groupTurnFailed {
		t.Fatalf("provider error turn status = %q (%+v)", turn.Status, turn)
	}
	if !strings.Contains(turn.Error, "insufficient balance") ||
		strings.Contains(turn.Error, "request_id") ||
		strings.Contains(turn.ReplyText, "API Error") {
		t.Fatalf("provider error copy = %q reply=%q", turn.Error, turn.ReplyText)
	}
}

func TestProviderErrorReplyRecognition(t *testing.T) {
	cases := []struct {
		text string
		want bool
		part string
	}{
		{"API Error: 402 Insufficient Balance (request_id: abc)", true, "insufficient balance"},
		{"API Error: 429 rate limited", true, "HTTP 429"},
		{"API Error: 503 Service Unavailable", true, "HTTP 503"},
		{"API Error: something", true, "model provider returned an error"},
		{"Nova: API Error: 402", false, ""},
		{"I will check the API Error: 402 handling next.", false, ""},
		{"", false, ""},
	}
	for _, tc := range cases {
		message, ok := providerErrorReply(tc.text)
		if ok != tc.want {
			t.Fatalf("providerErrorReply(%q) ok=%v, want %v (message %q)", tc.text, ok, tc.want, message)
		}
		if ok && !strings.Contains(strings.ToLower(message), strings.ToLower(tc.part)) {
			t.Fatalf("providerErrorReply(%q) = %q, want part %q", tc.text, message, tc.part)
		}
	}
}
