package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestChatCreateAndPermissionModeRoutes(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	created := make(chan protocol.SessionCreateParams, 4)
	updated := make(chan protocol.SessionUpdateParams, 4)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodSessionCreate:
					var request protocol.SessionCreateParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					created <- request
					return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
						ID: "ses_chat", Kind: request.Kind, Harness: request.Harness,
						PermissionMode: request.PermissionMode,
					}}, nil
				case protocol.MethodSessionUpdate:
					var request protocol.SessionUpdateParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					updated <- request
					mode := ""
					if request.PermissionMode != nil {
						mode = *request.PermissionMode
					}
					return protocol.SessionSnapshot{
						ID: request.SessionID, Kind: "chat", PermissionMode: mode,
						EffectivePermissionMode: mode,
					}, nil
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	status, body := adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/worktrees/wt_1/sessions",
		map[string]any{"kind": "chat", "harness": "claude"})
	if status != http.StatusOK {
		t.Fatalf("create: %d %s", status, body)
	}
	var launch protocol.SessionLaunchResult
	if err := json.Unmarshal(body, &launch); err != nil {
		t.Fatal(err)
	}
	if launch.Session.Kind != "chat" || launch.Session.PermissionMode != "full-access" {
		t.Fatalf("launch = %+v", launch.Session)
	}
	select {
	case request := <-created:
		if request.Kind != "chat" || request.WorktreeID != "wt_1" ||
			request.PermissionMode != "full-access" || request.ApprovalMode != "" {
			t.Fatalf("create params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("create was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/worktrees/wt_1/sessions",
		map[string]any{"kind": "chat", "harness": "claude", "permissionMode": "ask"})
	if status != http.StatusOK {
		t.Fatalf("create ask: %d %s", status, body)
	}
	select {
	case request := <-created:
		if request.PermissionMode != "ask" {
			t.Fatalf("create ask params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("create ask was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodPatch,
		"/v1/hosts/"+hostID+"/sessions/ses_chat", map[string]string{"permissionMode": "auto"})
	if status != http.StatusOK {
		t.Fatalf("update: %d %s", status, body)
	}
	var updatedBody struct {
		Session protocol.SessionSnapshot `json:"session"`
	}
	if err := json.Unmarshal(body, &updatedBody); err != nil {
		t.Fatal(err)
	}
	if updatedBody.Session.PermissionMode != "auto" ||
		updatedBody.Session.EffectivePermissionMode != "auto" {
		t.Fatalf("updated snapshot = %+v", updatedBody.Session)
	}
	select {
	case request := <-updated:
		if request.PermissionMode == nil || *request.PermissionMode != "auto" {
			t.Fatalf("update params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("update was not forwarded")
	}
}

func TestChatRouteErrorMapping(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, _ json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodSessionUpdate:
					return nil, protocol.Errorf(protocol.ErrUnsupportedPermissionMode, "unsupported")
				case protocol.MethodSessionRespondPermission:
					return nil, protocol.Errorf(protocol.ErrChatRequestResolved, "resolved")
				case protocol.MethodSessionStopBackgroundTask:
					return nil, protocol.Errorf(protocol.ErrChatBackgroundTaskUnsupported, "unsupported")
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	status, body := adminDo(t, server, http.MethodPatch,
		"/v1/hosts/"+hostID+"/sessions/ses_chat", map[string]string{"permissionMode": "auto"})
	if status != http.StatusBadRequest {
		t.Fatalf("unsupported mode: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_chat/permissions",
		map[string]string{"requestId": "perm_1", "decision": "allow"})
	if status != http.StatusConflict {
		t.Fatalf("resolved request: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_chat/background-tasks/stop", map[string]string{})
	if status != http.StatusBadRequest {
		t.Fatalf("unsupported task stop: %d %s", status, body)
	}
}

func TestChatPromptAndHistoryRoutes(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	prompted := make(chan string, 1)
	cancelled := make(chan string, 1)
	answered := make(chan []string, 1)
	historyQuery := make(chan protocol.SessionChatHistoryParams, 1)
	subagentQuery := make(chan protocol.SessionChatSubagentHistoryParams, 1)
	stopTask := make(chan protocol.SessionStopBackgroundTaskParams, 2)
	uploaded := make(chan protocol.SessionAttachmentUploadParams, 1)
	deleted := make(chan string, 1)
	previewed := make(chan protocol.SessionAttachmentPreviewParams, 1)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodSessionPrompt:
					var request protocol.SessionPromptParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					prompted <- request.Input.Text
					return protocol.SessionPromptResult{TurnID: "trn_1"}, nil
				case protocol.MethodSessionCancelTurn:
					var request protocol.SessionCancelTurnParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					cancelled <- request.TurnID
					return map[string]any{}, nil
				case protocol.MethodSessionQueue:
					return protocol.SessionQueueResult{QueueID: "que_1"}, nil
				case protocol.MethodSessionQueueList:
					return protocol.SessionQueueListResult{Queue: []protocol.ChatQueueItemSnapshot{{QueueID: "que_1", Position: 1, Text: "later"}}}, nil
				case protocol.MethodSessionQueuedUpdate:
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionQueuedDelete:
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionSteer:
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionSteerQueued:
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionRespondQuestion:
					var request protocol.SessionRespondQuestionParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					answered <- request.Answers
					return map[string]any{}, nil
				case protocol.MethodSessionHandoffTerminal:
					return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
						ID: "ses_terminal", Kind: "terminal", State: "live",
					}}, nil
				case protocol.MethodSessionCommands:
					return protocol.SessionCommandsResult{Commands: []protocol.ChatCommandSnapshot{{
						Name: "fixture-command", Description: "Fixture command", Kind: "command",
					}}}, nil
				case protocol.MethodSessionAttachments:
					return protocol.SessionAttachmentsListResult{Attachments: []protocol.ChatAttachmentSnapshot{{
						AttachmentID: "att_1", Name: "shot.png", Mime: "image/png", Size: 3,
					}}}, nil
				case protocol.MethodSessionUploadAttachment:
					var request protocol.SessionAttachmentUploadParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					uploaded <- request
					return protocol.SessionAttachmentUploadResult{Attachment: protocol.ChatAttachmentSnapshot{
						AttachmentID: "att_1", Name: request.Name, Mime: request.Mime, Size: 3,
					}}, nil
				case protocol.MethodSessionAttachmentPreview:
					var request protocol.SessionAttachmentPreviewParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					previewed <- request
					return protocol.SessionAttachmentPreviewResult{
						Mime: "image/png", DataB64: protocol.EncodeBase64([]byte("png")),
					}, nil
				case protocol.MethodSessionDeleteAttachment:
					var request protocol.SessionAttachmentDeleteParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					deleted <- request.AttachmentID
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionChatHistory:
					var request protocol.SessionChatHistoryParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					historyQuery <- request
					return protocol.SessionChatHistoryResult{HasMore: false}, nil
				case protocol.MethodSessionChatSubagentHistory:
					var request protocol.SessionChatSubagentHistoryParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					subagentQuery <- request
					return protocol.SessionChatSubagentHistoryResult{
						HasMore: true,
						Items: []protocol.ChatItemSnapshot{{
							Ordinal: 9, TurnID: "trn_1", Kind: "message.completed", AgentID: "agent_1",
							Payload: json.RawMessage(`{"messageId":"cm1","text":"child"}`),
						}},
					}, nil
				case protocol.MethodSessionStopBackgroundTask:
					var request protocol.SessionStopBackgroundTaskParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					stopTask <- request
					return map[string]any{"ok": true}, nil
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	status, body := adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/prompt", map[string]string{"text": "hello"})
	if status != http.StatusOK {
		t.Fatalf("prompt: %d %s", status, body)
	}
	var promptResult protocol.SessionPromptResult
	if err := json.Unmarshal(body, &promptResult); err != nil || promptResult.TurnID != "trn_1" {
		t.Fatalf("prompt body = %s (%v)", body, err)
	}
	select {
	case text := <-prompted:
		if text != "hello" {
			t.Fatalf("prompted text = %q", text)
		}
	case <-time.After(time.Second):
		t.Fatal("prompt was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/sessions/ses_1/chat/history?before=5&limit=10", nil)
	if status != http.StatusOK {
		t.Fatalf("history: %d %s", status, body)
	}
	select {
	case query := <-historyQuery:
		if query.SessionID != "ses_1" || query.BeforeOrdinal != 5 || query.Limit != 10 {
			t.Fatalf("history query = %+v", query)
		}
	case <-time.After(time.Second):
		t.Fatal("history was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/sessions/ses_1/chat/subagents/agent_1/history?before=3&limit=7", nil)
	if status != http.StatusOK {
		t.Fatalf("subagent history: %d %s", status, body)
	}
	select {
	case query := <-subagentQuery:
		if query.SessionID != "ses_1" || query.AgentID != "agent_1" ||
			query.BeforeOrdinal != 3 || query.Limit != 7 {
			t.Fatalf("subagent query = %+v", query)
		}
	case <-time.After(time.Second):
		t.Fatal("subagent history was not forwarded")
	}
	var subagentResult protocol.SessionChatSubagentHistoryResult
	if err := json.Unmarshal(body, &subagentResult); err != nil {
		t.Fatal(err)
	}
	if !subagentResult.HasMore || len(subagentResult.Items) != 1 ||
		subagentResult.Items[0].AgentID != "agent_1" {
		t.Fatalf("subagent result = %+v", subagentResult)
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/background-tasks/stop",
		map[string]string{"taskId": "task_1"})
	if status != http.StatusOK {
		t.Fatalf("stop task: %d %s", status, body)
	}
	select {
	case request := <-stopTask:
		if request.SessionID != "ses_1" || request.TaskID != "task_1" {
			t.Fatalf("stop task params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("stop task was not forwarded")
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/background-tasks/stop", map[string]string{})
	if status != http.StatusOK {
		t.Fatalf("stop all: %d %s", status, body)
	}
	select {
	case request := <-stopTask:
		if request.SessionID != "ses_1" || request.TaskID != "" {
			t.Fatalf("stop all params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("stop all was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/sessions/ses_1/queue", nil)
	if status != http.StatusOK {
		t.Fatalf("queue list: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/queue", map[string]string{"text": "later"})
	if status != http.StatusOK {
		t.Fatalf("queue add: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPatch,
		"/v1/hosts/"+hostID+"/sessions/ses_1/queue/que_1", map[string]string{"text": "edited"})
	if status != http.StatusOK {
		t.Fatalf("queue edit: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/queue/que_1/steer", nil)
	if status != http.StatusOK {
		t.Fatalf("queue steer: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodDelete,
		"/v1/hosts/"+hostID+"/sessions/ses_1/queue/que_1", nil)
	if status != http.StatusOK {
		t.Fatalf("queue delete: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/steer", map[string]string{"text": "more"})
	if status != http.StatusOK {
		t.Fatalf("steer: %d %s", status, body)
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/handoff/terminal", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "ses_terminal") {
		t.Fatalf("handoff: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/sessions/ses_1/commands", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "fixture-command") {
		t.Fatalf("commands: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/sessions/ses_1/attachments", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "att_1") {
		t.Fatalf("attachments: %d %s", status, body)
	}
	uploadReq, err := http.NewRequest(http.MethodPost,
		server.URL+"/v1/hosts/"+hostID+"/sessions/ses_1/attachments?name=shot.png",
		bytes.NewReader([]byte("png")))
	if err != nil {
		t.Fatal(err)
	}
	uploadReq.Header.Set("Authorization", "Bearer admin_test")
	uploadReq.Header.Set("Content-Type", "image/png")
	uploadResp, err := http.DefaultClient.Do(uploadReq)
	if err != nil {
		t.Fatal(err)
	}
	uploadBody, _ := io.ReadAll(uploadResp.Body)
	uploadResp.Body.Close()
	if uploadResp.StatusCode != http.StatusOK || !strings.Contains(string(uploadBody), "att_1") {
		t.Fatalf("upload: %d %s", uploadResp.StatusCode, uploadBody)
	}
	select {
	case request := <-uploaded:
		if request.Name != "shot.png" || request.Mime != "image/png" || request.Data != protocol.EncodeBase64([]byte("png")) {
			t.Fatalf("upload request = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("upload was not forwarded")
	}
	status, body = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/sessions/ses_1/attachments/att_1/preview", nil)
	if status != http.StatusOK || string(body) != "png" {
		t.Fatalf("attachment preview: %d %s", status, body)
	}
	select {
	case request := <-previewed:
		if request.SessionID != "ses_1" || request.AttachmentID != "att_1" {
			t.Fatalf("preview request = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("attachment preview was not forwarded")
	}
	status, body = adminDo(t, server, http.MethodDelete,
		"/v1/hosts/"+hostID+"/sessions/ses_1/attachments/att_1", nil)
	if status != http.StatusOK {
		t.Fatalf("attachment delete: %d %s", status, body)
	}
	select {
	case attachmentID := <-deleted:
		if attachmentID != "att_1" {
			t.Fatalf("deleted attachment = %q", attachmentID)
		}
	case <-time.After(time.Second):
		t.Fatal("attachment delete was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/turns/trn_1/cancel", nil)
	if status != http.StatusOK {
		t.Fatalf("cancel: %d %s", status, body)
	}
	select {
	case turnID := <-cancelled:
		if turnID != "trn_1" {
			t.Fatalf("cancelled turn = %q", turnID)
		}
	case <-time.After(time.Second):
		t.Fatal("cancel was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/sessions/ses_1/questions",
		map[string]any{"requestId": "q_1", "answers": []string{"A", "B"}})
	if status != http.StatusOK {
		t.Fatalf("question: %d %s", status, body)
	}
	select {
	case answers := <-answered:
		if len(answers) != 2 || answers[0] != "A" || answers[1] != "B" {
			t.Fatalf("answers = %+v", answers)
		}
	case <-time.After(time.Second):
		t.Fatal("question response was not forwarded")
	}
}
