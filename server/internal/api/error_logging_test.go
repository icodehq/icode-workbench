package api

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type apiErrorEnvelope struct {
	Error struct {
		Code      string         `json:"code"`
		Message   string         `json:"message"`
		RequestID string         `json:"requestId"`
		Details   map[string]any `json:"details"`
	} `json:"error"`
}

func decodeAPIError(t *testing.T, body []byte) apiErrorEnvelope {
	t.Helper()
	var response apiErrorEnvelope
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("decode error body %s: %v", body, err)
	}
	return response
}

func testTextLogger(buf *bytes.Buffer) *slog.Logger {
	return slog.New(slog.NewTextHandler(buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

func logLineContaining(t *testing.T, logged, needle string) string {
	t.Helper()
	for _, line := range strings.Split(logged, "\n") {
		if strings.Contains(line, needle) {
			return line
		}
	}
	t.Fatalf("log %q has no line containing %q", logged, needle)
	return ""
}

func TestAPIErrorResponseSharesRequestIDWithLog(t *testing.T) {
	var logBuf bytes.Buffer
	app, err := New(Options{
		DataDir: t.TempDir(), MasterKey: bytes.Repeat([]byte{7}, 32), AdminToken: "admin_test",
		Logger: testTextLogger(&logBuf),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	server := httptest.NewServer(app.Handler())
	t.Cleanup(server.Close)

	status, body := adminDo(t, server, http.MethodGet, "/v1/groups/grp_missing", nil)
	if status != http.StatusNotFound {
		t.Fatalf("status = %d body = %s", status, body)
	}
	response := decodeAPIError(t, body)
	if response.Error.Code != protocol.ErrGroupNotFound || response.Error.RequestID == "" {
		t.Fatalf("error body = %+v", response.Error)
	}
	line := logLineContaining(t, logBuf.String(), "requestId="+response.Error.RequestID)
	for _, want := range []string{
		`msg="api error response"`,
		"level=WARN",
		"method=GET",
		"path=/v1/groups/grp_missing",
		"status=404",
		"code=group_not_found",
		"v1/groups/{groupId}",
	} {
		if !strings.Contains(line, want) {
			t.Fatalf("log line %q missing %q", line, want)
		}
	}
}

func TestAPIErrorWriterLogs5xxAtErrorWithSharedRequestID(t *testing.T) {
	var logBuf bytes.Buffer
	s := &Server{logger: testTextLogger(&logBuf)}
	handler := s.requestLogMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setAPIErrorHostID(r.Context(), "hst_9")
		writeAPIErrorDetails(w, r, http.StatusInternalServerError, protocol.ErrInternal,
			"unexpected host error: boom", json.RawMessage(`{"cause":"unknown"}`))
	}))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodDelete, "/v1/groups/grp_1", nil))
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", recorder.Code)
	}
	response := decodeAPIError(t, recorder.Body.Bytes())
	if response.Error.RequestID == "" || response.Error.Code != protocol.ErrInternal ||
		response.Error.Details["cause"] != "unknown" {
		t.Fatalf("error body = %+v", response.Error)
	}
	line := logLineContaining(t, logBuf.String(), "requestId="+response.Error.RequestID)
	for _, want := range []string{
		`msg="api error response"`,
		"level=ERROR",
		"method=DELETE",
		"path=/v1/groups/grp_1",
		"status=500",
		"code=internal",
		"hostId=hst_9",
		`details="{\"cause\":\"unknown\"}"`,
	} {
		if !strings.Contains(line, want) {
			t.Fatalf("log line %q missing %q", line, want)
		}
	}
}

func TestDeleteGroupStepFailureLogsAndDetails(t *testing.T) {
	var logBuf bytes.Buffer
	env := newGroupTestEnvWithLogger(t, testTextLogger(&logBuf))
	roomHost := env.enrollHost(t, "room-host", testGroupBot("bot_nova", "Nova", "Coordinator"))
	snap := env.createRoom(t, roomHost.hostID, "Locked room",
		map[string]string{"hostId": roomHost.hostID, "botId": "bot_nova"})

	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = protocol.ErrorfWithDetails(errPathBusy,
		"group workspace folder could not be removed: the folder or a file in it is in use (group-room/sub/file.txt)",
		map[string]any{
			"operation": "group workspace folder could not be removed",
			"path":      "group-room/sub/file.txt",
			"cause":     "path_busy",
		})
	roomHost.mu.Unlock()

	status, body := groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusConflict {
		t.Fatalf("status = %d body = %s", status, body)
	}
	response := decodeAPIError(t, body)
	if response.Error.Code != errPathBusy ||
		!strings.Contains(response.Error.Message, "the folder or a file in it is in use") ||
		response.Error.RequestID == "" ||
		response.Error.Details["path"] != "group-room/sub/file.txt" ||
		response.Error.Details["cause"] != "path_busy" ||
		response.Error.Details["operation"] != "group workspace folder could not be removed" {
		t.Fatalf("error body = %+v", response.Error)
	}
	stepLine := logLineContaining(t, logBuf.String(), `msg="group delete step failed"`)
	for _, want := range []string{
		"step=workspace-delete",
		"groupId=" + snap.ID,
		"hostId=" + roomHost.hostID,
		"memberCount=1",
		"error=",
	} {
		if !strings.Contains(stepLine, want) {
			t.Fatalf("step log %q missing %q", stepLine, want)
		}
	}
	writerLine := logLineContaining(t, logBuf.String(), "requestId="+response.Error.RequestID)
	for _, want := range []string{
		`msg="api error response"`,
		"level=WARN",
		"status=409",
		"code=path_busy",
		"hostId=" + roomHost.hostID,
		"group-room/sub/file.txt",
	} {
		if !strings.Contains(writerLine, want) {
			t.Fatalf("writer log %q missing %q", writerLine, want)
		}
	}
	if got := env.getGroup(t, snap.ID); got.ID != snap.ID {
		t.Fatalf("room was deleted on failure: %+v", got)
	}

	// An internal error is logged at ERROR with the same request id.
	logBuf.Reset()
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = protocol.ErrorfWithDetails(protocol.ErrInternal,
		"unexpected host error: boom", map[string]any{"cause": "unknown"})
	roomHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusInternalServerError {
		t.Fatalf("internal status = %d body = %s", status, body)
	}
	internalResponse := decodeAPIError(t, body)
	internalLine := logLineContaining(t, logBuf.String(), "requestId="+internalResponse.Error.RequestID)
	for _, want := range []string{
		`msg="api error response"`,
		"level=ERROR",
		"status=500",
		"code=internal",
		"hostId=" + roomHost.hostID,
	} {
		if !strings.Contains(internalLine, want) {
			t.Fatalf("internal log %q missing %q", internalLine, want)
		}
	}

	// A close-seat failure logs the member host and still returns the typed error.
	logBuf.Reset()
	roomHost.mu.Lock()
	roomHost.deleteWorkspaceErr = nil
	roomHost.closeErr = protocol.Errorf(protocol.ErrForbidden, "permission denied")
	roomHost.mu.Unlock()
	status, body = groupHTTP(t, env, http.MethodDelete, "/v1/groups/"+snap.ID, nil)
	if status != http.StatusForbidden {
		t.Fatalf("close-seat status = %d body = %s", status, body)
	}
	closeResponse := decodeAPIError(t, body)
	if closeResponse.Error.Code != protocol.ErrForbidden || closeResponse.Error.RequestID == "" {
		t.Fatalf("close-seat error body = %+v", closeResponse.Error)
	}
	closeLine := logLineContaining(t, logBuf.String(), `msg="group delete step failed"`)
	for _, want := range []string{
		"step=close-seat",
		"groupId=" + snap.ID,
		"hostId=" + roomHost.hostID,
		"botId=bot_nova",
		"memberCount=1",
	} {
		if !strings.Contains(closeLine, want) {
			t.Fatalf("close-seat log %q missing %q", closeLine, want)
		}
	}
}
