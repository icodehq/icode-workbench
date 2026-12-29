package api

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestGroupTurnStreamingProgressAndHandoffTargets(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Progress room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	groupID := snap.ID
	posted := env.post(t, groupID, "Plan the release")
	postID := posted.Posts[0].ID
	env.tick(t)

	seat := roomHost.seatSession(groupID, "bot_nova")
	if seat == nil {
		t.Fatal("nova seat missing")
	}
	roomHost.setStreamingText(seat.ID, "Working on the plan")
	env.tick(t)
	streaming := env.getGroup(t, groupID)
	post := findPost(streaming, postID)
	if post == nil || len(post.Turns) != 1 {
		t.Fatalf("streaming post = %+v", post)
	}
	turn := post.Turns[0]
	if turn.Status != groupTurnRunning || turn.StreamingText != "Working on the plan" {
		t.Fatalf("streaming turn = %+v", turn)
	}
	if turn.HandoffTo != nil {
		t.Fatalf("handoff targets before completion = %v", turn.HandoffTo)
	}

	roomHost.completeSeat(seat.ID, "Plan ready. @Patch please verify.")
	env.tick(t)
	completed := env.getGroup(t, groupID)
	post = findPost(completed, postID)
	if post == nil || len(post.Turns) != 2 {
		t.Fatalf("completed turns = %+v", post)
	}
	root, handoff := post.Turns[0], post.Turns[1]
	if root.Status != groupTurnCompleted || root.StreamingText != "" {
		t.Fatalf("root after completion = %+v", root)
	}
	if len(root.HandoffTo) != 1 || root.HandoffTo[0] != "Patch" {
		t.Fatalf("handoff targets = %v", root.HandoffTo)
	}
	if handoff.MemberName != "Patch" || !handoff.Handoff {
		t.Fatalf("handoff turn = %+v", handoff)
	}
}

func TestGroupPromptKeepsRoomDiscipline(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Discipline room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	env.post(t, snap.ID, "Check the draft")
	env.tick(t)
	wake := roomHost.lastWake()
	for _, want := range []string{
		"keep it concise",
		"one short line saying what you started or sent",
		"not paste internal working logs",
		"Hand-offs exist only when you mention @Name",
		"Never claim you handed work",
		"never mention someone merely to acknowledge",
		"Prefer reuse over more worktrees",
		"verification and checks reuse the same worktree",
		"follow-ups use `worker send`",
		"keep docs, specs, and evidence in the workspace folder",
	} {
		if !strings.Contains(wake.Text, want) {
			t.Fatalf("prompt missing %q:\n%s", want, wake.Text)
		}
	}
}

func TestGroupHandoffPromptReturnsToCoordinator(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoomWithReplyMode(t, roomHost.hostID, "Coordinator room",
		map[string]string{"kind": "bot", "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	env.post(t, snap.ID, "@Nova ask Patch to check the draft")
	env.tick(t)
	novaSeat := roomHost.seatSession(snap.ID, "bot_nova")
	if novaSeat == nil {
		t.Fatal("nova seat missing")
	}
	roomHost.completeSeat(novaSeat.ID, "@Patch check the draft")
	env.tick(t)
	wake := roomHost.lastWake()
	if !strings.Contains(wake.Text, "mention @Nova so the coordinator can close the loop with the owner") {
		t.Fatalf("member handoff prompt missing coordinator close-out:\n%s", wake.Text)
	}
}

func TestGroupMemberShowsActiveWorkers(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Worker room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	now := time.Now().UTC()
	dispatch := BotDispatch{
		ID: "wrk_group_progress", BotHostID: roomHost.hostID, BotID: "bot_nova",
		BotChatID: "ses_home", TargetHostID: roomHost.hostID,
		RepoID: "repo_1", RepoName: "iCode", Title: "IT-002 paste images",
		Branch: "icode/it-002", Prompt: "Work.", Status: botDispatchRunning,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := env.app.store.insertBotDispatch(context.Background(), dispatch); err != nil {
		t.Fatal(err)
	}
	withWorker := env.getGroup(t, snap.ID)
	nova := findMember(withWorker, "bot_nova")
	if nova == nil || nova.Presence != "working" || len(nova.ActiveWorkers) != 1 ||
		nova.ActiveWorkers[0].Title != "IT-002 paste images" ||
		nova.ActiveWorkers[0].Status != botDispatchRunning {
		t.Fatalf("member with worker = %+v", nova)
	}
	patch := findMember(withWorker, "bot_patch")
	if patch == nil || patch.Presence != "idle" || len(patch.ActiveWorkers) != 0 {
		t.Fatalf("member without worker = %+v", patch)
	}

	if _, err := env.app.store.finishBotDispatch(context.Background(), dispatch.ID, botDispatchCompleted, "done", "", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	finished := env.getGroup(t, snap.ID)
	nova = findMember(finished, "bot_nova")
	if nova == nil || nova.Presence != "idle" || len(nova.ActiveWorkers) != 0 {
		t.Fatalf("member after worker finished = %+v", nova)
	}
}
