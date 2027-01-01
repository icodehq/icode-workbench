package api

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestGroupDeleteReversibleOrderAndRetryWithTypedError(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	remoteHost := env.enrollHost(t, "remote-host", testGroupBot("bot_scribe", "Scribe", "Writer"))
	groupID := env.createRoom(t, roomHost.hostID, "DelRetry room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"},
		map[string]string{"hostId": remoteHost.hostID, "botId": "bot_scribe"},
	).ID

	posted := env.post(t, groupID, "@Nova keep this post")
	postID := posted.Posts[len(posted.Posts)-1].ID
	driveGroupTurn(t, env, roomHost, groupID, postID, "Member reply kept on failure.")

	localSeat := roomHost.seatSession(groupID, "bot_nova")
	if localSeat == nil {
		t.Fatal("missing local seat session")
	}
	remoteSeat := remoteHost.seatSession(groupID, "bot_scribe")
	if remoteSeat == nil {
		t.Fatal("missing remote seat session")
	}

	// Fail the workspace delete with the typed path_busy error batch 1 maps.
	const busyPath = "group-delretry-room/locked/proof.txt"
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = protocol.ErrorfWithDetails(errPathBusy,
		"group workspace folder could not be removed: the folder or a file in it is in use ("+busyPath+")",
		map[string]any{
			"operation": "group workspace folder could not be removed",
			"path":      busyPath,
			"cause":     errPathBusy,
		})
	roomHost.mu.Unlock()
	roomHost.clearEvents()
	remoteHost.clearEvents()

	status, body := groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID, nil)
	if status != http.StatusConflict {
		t.Fatalf("failed delete status = %d body = %s", status, body)
	}
	response := decodeAPIError(t, body)
	if response.Error.Code != errPathBusy ||
		!strings.Contains(response.Error.Message, busyPath) ||
		response.Error.Details["path"] != busyPath ||
		response.Error.Details["cause"] != errPathBusy ||
		response.Error.RequestID == "" {
		t.Fatalf("error body = %+v", response.Error)
	}

	// The room, posts, members and seat rows/transcripts stay intact; seats
	// were only stopped.
	afterFailure := env.getGroup(t, groupID)
	if afterFailure.ID != groupID || len(afterFailure.Members) != 2 || len(afterFailure.Posts) != 1 {
		t.Fatalf("room after failed delete = %+v", afterFailure)
	}
	post := findPost(afterFailure, postID)
	if post == nil || !strings.Contains(post.Text, "keep this post") || len(post.Turns) != 1 ||
		post.Turns[0].ReplyText != "Member reply kept on failure." {
		t.Fatalf("post after failed delete = %+v", post)
	}
	if state, reply, ok := roomHost.seatState(localSeat.ID); !ok || state != "exited" ||
		reply != "Member reply kept on failure." {
		t.Fatalf("local seat after failed delete = state %q reply %q ok %v", state, reply, ok)
	}
	if state, _, ok := remoteHost.seatState(remoteSeat.ID); !ok || state != "exited" {
		t.Fatalf("remote seat after failed delete = state %q ok %v", state, ok)
	}

	// Order: every seat is stopped reversibly (keepHistory=true) before the
	// workspace delete; no seat history was removed before it failed.
	events := roomHost.eventLog()
	wantFailed := []string{
		"close:bot_nova:keepHistory=true",
		"workspace-delete:" + groupID,
	}
	if len(events) != len(wantFailed) {
		t.Fatalf("room host events after failed delete = %v, want %v", events, wantFailed)
	}
	for index, want := range wantFailed {
		if events[index] != want {
			t.Fatalf("room host events after failed delete = %v, want %v", events, wantFailed)
		}
	}
	for _, call := range roomHost.closeCallsSnapshot() {
		if !call.KeepHistory {
			t.Fatalf("seat history was removed before workspace delete succeeded: %+v", call)
		}
	}
	if remoteEvents := remoteHost.eventLog(); len(remoteEvents) != 1 ||
		remoteEvents[0] != "close:bot_scribe:keepHistory=true" {
		t.Fatalf("remote host events after failed delete = %v, want only the reversible stop", remoteEvents)
	}
	// The API room row still exists (deleteBotGroup was not reached).
	if status, _ := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID, nil); status != http.StatusOK {
		t.Fatalf("room status after failed delete = %d", status)
	}

	// The room keeps working after the failed delete: posting again resumes
	// the stopped seat instead of creating a new one, and the room history
	// stays usable.
	reopened := env.post(t, groupID, "Ping after failed delete.")
	driveGroupTurn(t, env, roomHost, groupID, reopened.Posts[len(reopened.Posts)-1].ID, "Seat restarted after failure.")
	if state, reply, ok := roomHost.seatState(localSeat.ID); !ok || state != "live" || reply != "Seat restarted after failure." {
		t.Fatalf("resumed seat after failed delete = state %q reply %q ok %v", state, reply, ok)
	}

	// Retry after the host can remove the folder: the workspace delete runs
	// again first, then seat rows/history are removed and the API row goes.
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = nil
	roomHost.mu.Unlock()
	roomHost.clearEvents()
	remoteHost.clearEvents()

	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID, nil)
	if status != http.StatusOK || !strings.Contains(string(body), "true") {
		t.Fatalf("retry delete = %d %s", status, body)
	}
	if status, _ := groupHTTP(t, env, http.MethodGet, "/v1/groups/"+groupID, nil); status != http.StatusNotFound {
		t.Fatalf("deleted room status = %d", status)
	}
	if _, ok := roomHost.workspace(groupID); ok {
		t.Fatal("workspace row still exists on room host")
	}
	if _, _, ok := roomHost.seatState(localSeat.ID); ok {
		t.Fatal("local seat row/history was not removed after the workspace delete succeeded")
	}
	if _, _, ok := remoteHost.seatState(remoteSeat.ID); ok {
		t.Fatal("remote seat row/history was not removed after the workspace delete succeeded")
	}
	roomHost.mu.Lock()
	workspaceDeleteCalls := append([]string(nil), roomHost.workspaceDeleteCalls...)
	roomHost.mu.Unlock()
	if len(workspaceDeleteCalls) != 2 {
		t.Fatalf("workspace delete calls = %v, want the failed attempt plus the retry", workspaceDeleteCalls)
	}
	events = roomHost.eventLog()
	wantRetry := []string{
		"close:bot_nova:keepHistory=true",
		"workspace-delete:" + groupID,
		"close:bot_nova:keepHistory=false",
	}
	if len(events) != len(wantRetry) {
		t.Fatalf("room host retry events = %v, want %v", events, wantRetry)
	}
	for index, want := range wantRetry {
		if events[index] != want {
			t.Fatalf("room host retry events = %v, want %v", events, wantRetry)
		}
	}
	remoteEvents := remoteHost.eventLog()
	wantRemote := []string{
		"close:bot_scribe:keepHistory=true",
		"close:bot_scribe:keepHistory=false",
	}
	if len(remoteEvents) != len(wantRemote) {
		t.Fatalf("remote host retry events = %v, want %v", remoteEvents, wantRemote)
	}
	for index, want := range wantRemote {
		if remoteEvents[index] != want {
			t.Fatalf("remote host retry events = %v, want %v", remoteEvents, wantRemote)
		}
	}
}

func TestGroupDeleteSeatStopFailureAbortsBeforeWorkspaceDelete(t *testing.T) {
	env := newGroupTestEnv(t)
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	groupID := env.createRoom(t, roomHost.hostID, "Stop fail room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"}).ID
	seat := roomHost.seatSession(groupID, "bot_nova")
	if seat == nil {
		t.Fatal("missing seat session")
	}
	roomHost.mu.Lock()
	roomHost.closeErr = protocol.Errorf(protocol.ErrForbidden, "permission denied")
	roomHost.mu.Unlock()
	roomHost.clearEvents()

	status, body := groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID, nil)
	if status != http.StatusForbidden {
		t.Fatalf("stop failure status = %d body = %s", status, body)
	}
	if response := decodeAPIError(t, body); response.Error.Code != protocol.ErrForbidden {
		t.Fatalf("error body = %+v", response.Error)
	}
	for _, event := range roomHost.eventLog() {
		if strings.HasPrefix(event, "workspace-delete:") {
			t.Fatalf("workspace delete ran after a non-ignorable seat stop failure: %v", roomHost.eventLog())
		}
	}
	if state, _, ok := roomHost.seatState(seat.ID); !ok || state != "live" {
		t.Fatalf("seat after aborted delete = state %q ok %v", state, ok)
	}
	if got := env.getGroup(t, groupID); got.ID != groupID {
		t.Fatalf("room after aborted delete = %+v", got)
	}
}

func TestGroupCleanupRetryLogsFailuresWithBackoff(t *testing.T) {
	var logBuf bytes.Buffer
	env := newGroupTestEnvWithLogger(t, testTextLogger(&logBuf))
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	groupID := env.createRoom(t, roomHost.hostID, "Cleanup room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"}).ID

	fakeNow := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	env.app.groups.now = func() time.Time { return fakeNow }

	env.disconnectHost(t, roomHost)
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = protocol.ErrorfWithDetails(errPathBusy,
		"group workspace folder could not be removed: the folder or a file in it is in use (cleanup-room/locked)",
		map[string]any{"path": "cleanup-room/locked", "cause": errPathBusy})
	roomHost.mu.Unlock()
	status, body := groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+groupID, nil)
	if status != http.StatusOK {
		t.Fatalf("offline delete = %d %s", status, body)
	}
	cleanups, err := env.app.store.listBotGroupCleanups(context.Background(), 10)
	if err != nil || len(cleanups) != 1 || cleanups[0].Kind != "workspace" {
		t.Fatalf("cleanups after offline delete = %+v, %v", cleanups, err)
	}
	cleanupID := cleanups[0].ID

	env.reconnectHost(t, roomHost)
	logBuf.Reset()
	env.tick(t)
	failLine := logLineContaining(t, logBuf.String(), `msg="group cleanup attempt failed"`)
	for _, want := range []string{
		"level=WARN", "kind=workspace", "hostId=" + roomHost.hostID, "groupId=" + groupID,
		"attempts=1", "lastError=", "backoff=2s",
	} {
		if !strings.Contains(failLine, want) {
			t.Fatalf("cleanup failure log %q missing %q", failLine, want)
		}
	}
	if got := cleanupAttempts(t, env, cleanupID); got != 1 {
		t.Fatalf("cleanup attempts after first failure = %d, want 1", got)
	}

	// The next tick runs before the backoff window: no new attempt, no new log.
	logBuf.Reset()
	env.tick(t)
	if strings.Contains(logBuf.String(), `msg="group cleanup attempt failed"`) {
		t.Fatalf("cleanup retried before backoff elapsed: %s", logBuf.String())
	}
	if got := cleanupAttempts(t, env, cleanupID); got != 1 {
		t.Fatalf("cleanup attempts during backoff = %d, want 1", got)
	}

	// After the backoff window the retry logs the second attempt with a longer delay.
	fakeNow = fakeNow.Add(3 * time.Second)
	logBuf.Reset()
	env.tick(t)
	failLine = logLineContaining(t, logBuf.String(), `msg="group cleanup attempt failed"`)
	for _, want := range []string{"attempts=2", "backoff=4s"} {
		if !strings.Contains(failLine, want) {
			t.Fatalf("second cleanup failure log %q missing %q", failLine, want)
		}
	}
	if got := cleanupAttempts(t, env, cleanupID); got != 2 {
		t.Fatalf("cleanup attempts after second failure = %d, want 2", got)
	}

	// Once the host can remove the workspace the job completes and disappears.
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = nil
	roomHost.mu.Unlock()
	fakeNow = fakeNow.Add(10 * time.Second)
	logBuf.Reset()
	env.tick(t)
	if strings.Contains(logBuf.String(), `msg="group cleanup attempt failed"`) {
		t.Fatalf("cleanup failed after host recovered: %s", logBuf.String())
	}
	completedLine := logLineContaining(t, logBuf.String(), `msg="group cleanup completed"`)
	if !strings.Contains(completedLine, "kind=workspace") {
		t.Fatalf("cleanup completion log = %q", completedLine)
	}
	if _, ok := roomHost.workspace(groupID); ok {
		t.Fatal("workspace row still exists after cleanup completed")
	}
	cleanups, _ = env.app.store.listBotGroupCleanups(context.Background(), 10)
	if len(cleanups) != 0 {
		t.Fatalf("cleanups after completion = %+v", cleanups)
	}
}

func cleanupAttempts(t *testing.T, env *groupTestEnv, cleanupID string) int {
	t.Helper()
	cleanups, err := env.app.store.listBotGroupCleanups(context.Background(), 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range cleanups {
		if job.ID == cleanupID {
			return job.Attempts
		}
	}
	t.Fatalf("cleanup %s not found in %+v", cleanupID, cleanups)
	return 0
}
