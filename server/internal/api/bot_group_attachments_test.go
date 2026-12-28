package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestGroupAttachmentUploadValidationAndDelete(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_patch", "Patch", "Maintainer"))
	snap := env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
	)
	groupID := snap.ID

	status, body := env.uploadGroupAttachment(t, groupID, "shot.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload: %d %s", status, body)
	}
	upload := decodeGroupAttachmentUpload(t, body)
	if !strings.HasPrefix(upload.AttachmentID, "gatt_") || len(upload.AttachmentID) != len("gatt_")+24 {
		t.Fatalf("attachment id = %q", upload.AttachmentID)
	}
	if upload.Name != "shot.png" || upload.Mime != "image/png" ||
		upload.Size != int64(len(fakePNGBytes)) ||
		upload.Path != ".icode/attachments/"+upload.AttachmentID+"-shot.png" {
		t.Fatalf("upload = %+v", upload)
	}
	roomHost.mu.Lock()
	if len(roomHost.uploadCalls) != 1 || roomHost.uploadCalls[0].GroupID != groupID ||
		roomHost.uploadCalls[0].Mime != "image/png" {
		t.Fatalf("upload calls = %+v", roomHost.uploadCalls)
	}
	stored := roomHost.attachments[groupID][upload.AttachmentID]
	roomHost.mu.Unlock()
	if stored.Path != upload.Path || string(stored.Data) != string(fakePNGBytes) {
		t.Fatalf("stored host attachment = %+v", stored)
	}
	row, err := env.app.store.getBotGroupAttachment(context.Background(), groupID, upload.AttachmentID)
	if err != nil || row.State != "staged" || row.Path != upload.Path || row.PostID != "" {
		t.Fatalf("staged row = %+v, %v", row, err)
	}

	// Invalid uploads fail before reaching the host and leave no row or file.
	status, body = env.uploadGroupAttachment(t, groupID, "empty.png", "image/png", nil)
	if status != http.StatusBadRequest || !strings.Contains(string(body), "attachment is empty") {
		t.Fatalf("empty upload = %d %s", status, body)
	}
	status, body = env.uploadGroupAttachment(t, groupID, "notes.txt", "text/plain", []byte("hello"))
	if status != http.StatusBadRequest || !strings.Contains(string(body), "unsupported media type") {
		t.Fatalf("wrong type upload = %d %s", status, body)
	}
	status, body = env.uploadGroupAttachment(t, groupID, "fake.png", "image/png", []byte("not-a-png"))
	if status != http.StatusBadRequest || !strings.Contains(string(body), "does not match") {
		t.Fatalf("wrong bytes upload = %d %s", status, body)
	}
	oversized := make([]byte, protocol.MaxChatAttachmentBytes+1)
	copy(oversized, fakePNGBytes)
	status, body = env.uploadGroupAttachment(t, groupID, "big.png", "image/png", oversized)
	if status != http.StatusRequestEntityTooLarge || !strings.Contains(string(body), "too large") {
		t.Fatalf("oversized upload = %d %s", status, body)
	}
	roomHost.mu.Lock()
	callsAfterErrors := len(roomHost.uploadCalls)
	hostFiles := len(roomHost.attachments[groupID])
	roomHost.mu.Unlock()
	if callsAfterErrors != 1 || hostFiles != 1 {
		t.Fatalf("invalid uploads reached host: calls=%d files=%d", callsAfterErrors, hostFiles)
	}
	staged, err := env.app.store.countStagedBotGroupAttachments(context.Background(), groupID)
	if err != nil || staged != 1 {
		t.Fatalf("staged count after errors = %d, %v", staged, err)
	}

	// Host failure leaves no row and no file.
	roomHost.mu.Lock()
	roomHost.uploadErr = protocol.Errorf(protocol.ErrInvalidRequest, "host refused upload")
	roomHost.mu.Unlock()
	status, body = env.uploadGroupAttachment(t, groupID, "again.png", "image/png", fakePNGBytes)
	if status != http.StatusBadRequest || !strings.Contains(string(body), "host refused upload") {
		t.Fatalf("host failure upload = %d %s", status, body)
	}
	if count, _ := env.app.store.countStagedBotGroupAttachments(context.Background(), groupID); count != 1 {
		t.Fatalf("staged count after host failure = %d", count)
	}
	roomHost.mu.Lock()
	roomHost.uploadErr = nil
	roomHost.mu.Unlock()

	// Eight staged attachments are allowed; the ninth is rejected.
	ids := []string{upload.AttachmentID}
	for index := 1; index < groupMaxPostAttachments; index++ {
		status, body = env.uploadGroupAttachment(t, groupID, "img.png", "image/png", fakePNGBytes)
		if status != http.StatusOK {
			t.Fatalf("upload %d: %d %s", index, status, body)
		}
		ids = append(ids, decodeGroupAttachmentUpload(t, body).AttachmentID)
	}
	status, body = env.uploadGroupAttachment(t, groupID, "extra.png", "image/png", fakePNGBytes)
	if status != http.StatusBadRequest || !strings.Contains(string(body), "up to 8 images") {
		t.Fatalf("ninth upload = %d %s", status, body)
	}
	if count, _ := env.app.store.countStagedBotGroupAttachments(context.Background(), groupID); count != groupMaxPostAttachments {
		t.Fatalf("staged count at cap = %d", count)
	}

	// Deleting a staged attachment removes the row and the host file.
	removed := ids[0]
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID+"/attachments/"+removed, nil)
	if status != http.StatusOK || !strings.Contains(string(body), "true") {
		t.Fatalf("delete staged: %d %s", status, body)
	}
	if _, err := env.app.store.getBotGroupAttachment(context.Background(), groupID, removed); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted row lookup = %v", err)
	}
	roomHost.mu.Lock()
	if len(roomHost.deleteAttachmentCalls) != 1 ||
		roomHost.deleteAttachmentCalls[0].AttachmentID != removed ||
		roomHost.deleteAttachmentCalls[0].Path != ".icode/attachments/"+removed+"-shot.png" {
		t.Fatalf("delete calls = %+v", roomHost.deleteAttachmentCalls)
	}
	if _, exists := roomHost.attachments[groupID][removed]; exists {
		t.Fatal("host file still exists after delete")
	}
	roomHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID+"/attachments/"+removed, nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), protocol.ErrChatAttachmentNotFound) {
		t.Fatalf("repeat delete = %d %s", status, body)
	}

	// A sent attachment cannot be deleted, and a foreign-group delete misses.
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{
		"text": "@Nova look", "attachments": []string{ids[1]},
	})
	if status != http.StatusOK {
		t.Fatalf("post with attachment: %d %s", status, body)
	}
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID+"/attachments/"+ids[1], nil)
	if status != http.StatusBadRequest || !strings.Contains(string(body), "already sent") {
		t.Fatalf("delete sent = %d %s", status, body)
	}
	foreign := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_patch"},
	)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+foreign.ID+"/attachments/"+ids[2], nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), protocol.ErrChatAttachmentNotFound) {
		t.Fatalf("foreign delete = %d %s", status, body)
	}
	if _, err := env.app.store.getBotGroupAttachment(context.Background(), groupID, ids[2]); err != nil {
		t.Fatalf("foreign delete touched the row: %v", err)
	}

	// An offline room host keeps the staged row so the delete can be retried.
	env.disconnectHost(t, roomHost)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID+"/attachments/"+ids[2], nil)
	if status != http.StatusServiceUnavailable || !strings.Contains(string(body), protocol.ErrHostOffline) {
		t.Fatalf("offline delete = %d %s", status, body)
	}
	if _, err := env.app.store.getBotGroupAttachment(context.Background(), groupID, ids[2]); err != nil {
		t.Fatalf("offline delete removed the row: %v", err)
	}
	env.reconnectHost(t, roomHost)
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID+"/attachments/"+ids[2], nil)
	if status != http.StatusOK {
		t.Fatalf("retried delete = %d %s", status, body)
	}
}

func TestGroupPostAttachmentsSnapshotAndLocalPrompt(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	snap := env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	groupID := snap.ID

	status, body := env.uploadGroupAttachment(t, groupID, "shot.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload: %d %s", status, body)
	}
	upload := decodeGroupAttachmentUpload(t, body)
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{
		"text": "@Nova read the screenshot", "attachments": []string{upload.AttachmentID},
	})
	if status != http.StatusOK {
		t.Fatalf("post with attachment: %d %s", status, body)
	}
	posted := decodeGroup(t, body)
	if len(posted.Posts) != 1 || posted.Posts[0].Text != "@Nova read the screenshot" {
		t.Fatalf("posted = %+v", posted.Posts)
	}
	post := posted.Posts[0]
	if len(post.Attachments) != 1 {
		t.Fatalf("post attachments = %+v", post.Attachments)
	}
	attachment := post.Attachments[0]
	if attachment.ID != upload.AttachmentID || attachment.Name != "shot.png" ||
		attachment.Mime != "image/png" || attachment.Size != int64(len(fakePNGBytes)) ||
		attachment.Path != upload.Path {
		t.Fatalf("snapshot attachment = %+v", attachment)
	}
	row, err := env.app.store.getBotGroupAttachment(context.Background(), groupID, upload.AttachmentID)
	if err != nil || row.State != "sent" || row.PostID != post.ID || row.SentAt == nil {
		t.Fatalf("sent row = %+v, %v", row, err)
	}
	if staged, _ := env.app.store.countStagedBotGroupAttachments(context.Background(), groupID); staged != 0 {
		t.Fatalf("staged after post = %d", staged)
	}

	// The local member prompt lists the workspace-relative path and instruction.
	env.tick(t)
	wake := roomHost.lastWake()
	if wake.BotID != "bot_nova" {
		t.Fatalf("wake bot = %+v", wake)
	}
	for _, want := range []string{
		"Images attached to the owner's post:",
		upload.Path,
		"shot.png",
		"image/png",
		"bytes)",
		"Open the image file(s) with your file tools to view them.",
	} {
		if !strings.Contains(wake.Text, want) {
			t.Fatalf("local prompt missing %q:\n%s", want, wake.Text)
		}
	}
	roomHost.mu.Lock()
	stageCalls := len(roomHost.stageFileCalls)
	roomHost.mu.Unlock()
	if stageCalls != 0 {
		t.Fatalf("local member staged files = %d", stageCalls)
	}

	// Hand-off turns also carry the attachment path.
	seat := roomHost.seatSession(groupID, "bot_nova")
	if seat == nil {
		t.Fatal("missing nova seat")
	}
	roomHost.completeSeat(seat.ID, "The screenshot says IT-002. @Patch please confirm.")
	env.tick(t)
	env.tick(t)
	var patchWake protocol.BotWakeParams
	roomHost.mu.Lock()
	for _, params := range roomHost.wakeParams {
		if params.BotID == "bot_patch" {
			patchWake = params
		}
	}
	roomHost.mu.Unlock()
	if patchWake.BotID != "bot_patch" || !strings.Contains(patchWake.Text, upload.Path) ||
		!strings.Contains(patchWake.Text, "Images attached to the owner's post:") {
		t.Fatalf("handoff prompt = %+v", patchWake)
	}

	// An image-only post is allowed and wakes the room's default replier.
	status, body = env.uploadGroupAttachment(t, groupID, "only.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload for image-only: %d %s", status, body)
	}
	onlyUpload := decodeGroupAttachmentUpload(t, body)
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{
		"text": "", "attachments": []string{onlyUpload.AttachmentID},
	})
	if status != http.StatusOK {
		t.Fatalf("image-only post: %d %s", status, body)
	}
	imageOnly := decodeGroup(t, body).Posts[1]
	if imageOnly.Text != "" || len(imageOnly.Attachments) != 1 || len(imageOnly.Turns) != 1 ||
		imageOnly.Turns[0].MemberName != "Nova" || imageOnly.Turns[0].TriggerKind != groupTriggerDefaultReplier {
		t.Fatalf("image-only post = %+v", imageOnly)
	}
	env.tick(t)
	wake = roomHost.lastWake()
	if wake.BotID != "bot_nova" || !strings.Contains(wake.Text, onlyUpload.Path) ||
		!strings.Contains(wake.Text, "(no text)") {
		t.Fatalf("image-only prompt = %+v", wake)
	}

	// The snapshot keeps attachments across reloads.
	reloaded := env.getGroup(t, groupID)
	reloadedPost := findPost(reloaded, post.ID)
	if reloadedPost == nil || len(reloadedPost.Attachments) != 1 ||
		reloadedPost.Attachments[0].Path != upload.Path {
		t.Fatalf("reloaded attachments = %+v", reloadedPost)
	}
}

func TestGroupAttachmentPostRejectionsLeaveNoPost(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host",
		testGroupBot("bot_nova", "Nova", "Coordinator"),
		testGroupBot("bot_patch", "Patch", "Maintainer"),
	)
	otherHost := env.enrollHost(t, "other-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	snap := env.createRoom(t, roomHost.hostID, "Release room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_patch"},
	)
	groupID := snap.ID
	status, body := env.uploadGroupAttachment(t, groupID, "shot.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload: %d %s", status, body)
	}
	upload := decodeGroupAttachmentUpload(t, body)

	otherSnap := env.createRoom(t, otherHost.hostID, "Other room",
		map[string]string{"hostId": otherHost.hostID, "botId": "bot_scribe"},
	)
	status, body = env.uploadGroupAttachment(t, otherSnap.ID, "other.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("other upload: %d %s", status, body)
	}
	foreignUpload := decodeGroupAttachmentUpload(t, body)

	before := len(env.getGroup(t, groupID).Posts)
	cases := []struct {
		name     string
		body     map[string]any
		status   int
		contains string
	}{
		{"empty text without attachments", map[string]any{"text": "  "}, http.StatusBadRequest, "post text is required"},
		{"unknown attachment", map[string]any{"text": "hi", "attachments": []string{"gatt_000000000000000000000000"}}, http.StatusBadRequest, "attachment is not available"},
		{"foreign attachment", map[string]any{"text": "hi", "attachments": []string{foreignUpload.AttachmentID}}, http.StatusBadRequest, "attachment is not available"},
		{"duplicate attachment", map[string]any{"text": "hi", "attachments": []string{upload.AttachmentID, upload.AttachmentID}}, http.StatusBadRequest, "duplicate attachment"},
		{"invalid attachment id", map[string]any{"text": "hi", "attachments": []string{"../escape"}}, http.StatusBadRequest, "invalid attachment id"},
		{"too many attachments", map[string]any{"text": "hi", "attachments": []string{
			"gatt_1", "gatt_2", "gatt_3", "gatt_4", "gatt_5", "gatt_6", "gatt_7", "gatt_8", "gatt_9",
		}}, http.StatusBadRequest, "at most 8 images"},
	}
	for _, testCase := range cases {
		status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", testCase.body)
		if status != testCase.status || !strings.Contains(string(body), testCase.contains) {
			t.Fatalf("%s: %d %s", testCase.name, status, body)
		}
	}
	after := env.getGroup(t, groupID)
	if len(after.Posts) != before {
		t.Fatalf("rejected posts were created: %d -> %d", before, len(after.Posts))
	}
	row, err := env.app.store.getBotGroupAttachment(context.Background(), groupID, upload.AttachmentID)
	if err != nil || row.State != "staged" || row.PostID != "" {
		t.Fatalf("staged attachment changed by rejection: %+v, %v", row, err)
	}
	roomHost.mu.Lock()
	_, hostFileExists := roomHost.attachments[groupID][upload.AttachmentID]
	roomHost.mu.Unlock()
	if !hostFileExists {
		t.Fatal("host file removed by rejected post")
	}
	foreignRow, err := env.app.store.getBotGroupAttachment(context.Background(), otherSnap.ID, foreignUpload.AttachmentID)
	if err != nil || foreignRow.State != "staged" {
		t.Fatalf("foreign attachment changed: %+v, %v", foreignRow, err)
	}

	// The store transaction rolls back the post when an attachment is missing.
	ctx := context.Background()
	txErr := env.app.store.insertBotGroupPostWithAttachments(ctx, BotGroupPost{
		ID: "gpost_tx_fail", GroupID: groupID, Seq: 99, Text: "tx", CreatedAt: time.Now().UTC(),
	}, []string{upload.AttachmentID, "gatt_ffffffffffffffffffffffff"})
	if !errors.Is(txErr, errGroupAttachmentUnavailable) {
		t.Fatalf("transaction error = %v", txErr)
	}
	if _, err := env.app.store.getBotGroupPost(ctx, "gpost_tx_fail"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("failed transaction left a post: %v", err)
	}
	row, err = env.app.store.getBotGroupAttachment(ctx, groupID, upload.AttachmentID)
	if err != nil || row.State != "staged" || row.PostID != "" {
		t.Fatalf("failed transaction changed attachment: %+v, %v", row, err)
	}
}

func TestGroupRemoteMemberAttachmentStagingAndFailure(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	snap := env.createRoomWithReplyMode(t, roomHost.hostID, "Release room", BotGroupReplyMode{Kind: groupReplyModeMentions},
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	)
	groupID := snap.ID

	status, body := env.uploadGroupAttachment(t, groupID, "shot.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload: %d %s", status, body)
	}
	upload := decodeGroupAttachmentUpload(t, body)
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{
		"text": "@Scribe look at this", "attachments": []string{upload.AttachmentID},
	})
	if status != http.StatusOK {
		t.Fatalf("post: %d %s", status, body)
	}
	postID := decodeGroup(t, body).Posts[0].ID
	env.tick(t)
	scribeSeat := remoteHost.seatSession(groupID, "bot_scribe")
	if scribeSeat == nil {
		t.Fatal("missing scribe seat")
	}
	roomHost.mu.Lock()
	if len(roomHost.groupPreviewCalls) != 1 ||
		roomHost.groupPreviewCalls[0].GroupID != groupID ||
		roomHost.groupPreviewCalls[0].Path != upload.Path {
		t.Fatalf("group preview calls = %+v", roomHost.groupPreviewCalls)
	}
	roomHost.mu.Unlock()
	remoteHost.mu.Lock()
	if len(remoteHost.stageFileCalls) != 1 ||
		remoteHost.stageFileCalls[0].SessionID != scribeSeat.ID ||
		remoteHost.stageFileCalls[0].Name != "shot.png" {
		t.Fatalf("stage file calls = %+v", remoteHost.stageFileCalls)
	}
	stagedData, err := protocol.DecodeBase64(remoteHost.stageFileCalls[0].Data, protocol.MaxChatStagedFileBytes)
	if err != nil || string(stagedData) != string(fakePNGBytes) {
		t.Fatalf("staged data = %d bytes, %v", len(stagedData), err)
	}
	remoteHost.mu.Unlock()
	wake := remoteHost.lastWake()
	if wake.BotID != "bot_scribe" || !strings.Contains(wake.Text, ".icode/drops/shot.png") ||
		strings.Contains(wake.Text, upload.Path) ||
		!strings.Contains(wake.Text, "Images attached to the owner's post:") ||
		!strings.Contains(wake.Text, "Open the image file(s) with your file tools to view them.") {
		t.Fatalf("remote prompt = %+v", wake)
	}
	remoteHost.completeSeat(scribeSeat.ID, "I can see the screenshot.")
	env.tick(t)

	// A staging failure fails the turn with a clear error.
	status, body = env.uploadGroupAttachment(t, groupID, "second.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload second: %d %s", status, body)
	}
	second := decodeGroupAttachmentUpload(t, body)
	remoteHost.mu.Lock()
	remoteHost.stageFileErr = protocol.Errorf(protocol.ErrInternal, "disk full")
	remoteHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{
		"text": "@Scribe second", "attachments": []string{second.AttachmentID},
	})
	if status != http.StatusOK {
		t.Fatalf("post second: %d %s", status, body)
	}
	secondPostID := decodeGroup(t, body).Posts[1].ID
	wakesBefore := remoteHost.wakeCount()
	env.tick(t)
	failedPost := findPost(env.getGroup(t, groupID), secondPostID)
	if failedPost == nil || len(failedPost.Turns) != 1 || failedPost.Turns[0].Status != groupTurnFailed ||
		failedPost.Turns[0].Error != groupAttachmentDeliveryError {
		t.Fatalf("failed remote turn = %+v", failedPost)
	}
	if remoteHost.wakeCount() != wakesBefore {
		t.Fatal("member was woken after attachment delivery failed")
	}

	// Retrying the failed turn stages again and includes the attachment path.
	remoteHost.mu.Lock()
	remoteHost.stageFileErr = nil
	remoteHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/turns/"+failedPost.Turns[0].ID+"/retry", nil)
	if status != http.StatusOK {
		t.Fatalf("retry: %d %s", status, body)
	}
	env.tick(t)
	remoteHost.mu.Lock()
	stageCalls := len(remoteHost.stageFileCalls)
	remoteHost.mu.Unlock()
	if stageCalls != 3 {
		t.Fatalf("stage calls after retry = %d", stageCalls)
	}
	retriedWake := remoteHost.lastWake()
	if !strings.Contains(retriedWake.Text, ".icode/drops/") ||
		!strings.Contains(retriedWake.Text, "Images attached to the owner's post:") {
		t.Fatalf("retry prompt = %+v", retriedWake)
	}
	retriedPost := findPost(env.getGroup(t, groupID), secondPostID)
	if retriedPost == nil || len(retriedPost.Turns) != 2 ||
		(retriedPost.Turns[1].Status != groupTurnRunning && retriedPost.Turns[1].Status != groupTurnCompleted) {
		t.Fatalf("retried turn = %+v", retriedPost)
	}
	remoteHost.completeSeat(scribeSeat.ID, "Done.")
	env.tick(t)

	// A room-host preview failure is reported the same way.
	status, body = env.uploadGroupAttachment(t, groupID, "third.png", "image/png", fakePNGBytes)
	if status != http.StatusOK {
		t.Fatalf("upload third: %d %s", status, body)
	}
	third := decodeGroupAttachmentUpload(t, body)
	roomHost.mu.Lock()
	roomHost.groupPreviewErr = protocol.Errorf(protocol.ErrInternal, "preview failed")
	roomHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodPost, "/v1/groups/"+groupID+"/posts", map[string]any{
		"text": "@Scribe third", "attachments": []string{third.AttachmentID},
	})
	if status != http.StatusOK {
		t.Fatalf("post third: %d %s", status, body)
	}
	thirdPostID := decodeGroup(t, body).Posts[2].ID
	env.tick(t)
	thirdPost := findPost(env.getGroup(t, groupID), thirdPostID)
	if thirdPost == nil || len(thirdPost.Turns) != 1 || thirdPost.Turns[0].Status != groupTurnFailed ||
		thirdPost.Turns[0].Error != groupAttachmentDeliveryError {
		t.Fatalf("preview failure turn = %+v", thirdPost)
	}
	_ = postID
}
