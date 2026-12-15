package host

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func TestChatSessionRPCs(t *testing.T) {
	backend := &fakeBackend{snapshot: session.Snapshot{ID: "ses_chat", Kind: session.KindChat, State: session.StateLive}}
	agent := &Agent{backend: backend}
	ctx := context.Background()

	prompt, err := agent.handleRequest(ctx, protocol.MethodSessionPrompt, mustJSON(t, protocol.SessionPromptParams{
		SessionID: "ses_chat", Input: protocol.ChatPromptInput{Text: "hello"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if prompt.(protocol.SessionPromptResult).TurnID != "trn_fixture" {
		t.Fatalf("prompt = %+v", prompt)
	}

	for _, tc := range []struct {
		method string
		params any
	}{
		{protocol.MethodSessionQueue, protocol.SessionQueueParams{SessionID: "ses_chat", Text: "later", Author: "desk"}},
		{protocol.MethodSessionQueuedUpdate, protocol.SessionQueuedUpdateParams{SessionID: "ses_chat", QueueID: "que_1", Text: "edited"}},
		{protocol.MethodSessionQueuedDelete, protocol.SessionQueuedDeleteParams{SessionID: "ses_chat", QueueID: "que_1"}},
		{protocol.MethodSessionSteer, protocol.SessionSteerParams{SessionID: "ses_chat", Text: "more"}},
		{protocol.MethodSessionSteerQueued, protocol.SessionSteerQueuedParams{SessionID: "ses_chat", QueueID: "que_1"}},
		{protocol.MethodSessionCancelTurn, protocol.SessionCancelTurnParams{SessionID: "ses_chat", TurnID: "trn_1"}},
		{protocol.MethodSessionRespondPermission, protocol.SessionRespondPermissionParams{SessionID: "ses_chat", RequestID: "perm_1", Decision: "allow"}},
		{protocol.MethodSessionRespondQuestion, protocol.SessionRespondQuestionParams{SessionID: "ses_chat", RequestID: "q_1", Answers: []string{"A"}}},
	} {
		if _, err := agent.handleRequest(ctx, tc.method, mustJSON(t, tc.params)); err != nil {
			t.Fatalf("%s: %v", tc.method, err)
		}
	}

	queueResult, err := agent.handleRequest(ctx, protocol.MethodSessionQueueList,
		mustJSON(t, protocol.SessionQueueListParams{SessionID: "ses_chat"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(queueResult.(protocol.SessionQueueListResult).Queue) != 1 {
		t.Fatalf("queue = %+v", queueResult)
	}

	history, err := agent.handleRequest(ctx, protocol.MethodSessionChatHistory,
		mustJSON(t, protocol.SessionChatHistoryParams{SessionID: "ses_chat", Limit: 10}))
	if err != nil {
		t.Fatal(err)
	}
	if history.(protocol.SessionChatHistoryResult).HasMore {
		t.Fatal("unexpected history page")
	}

	handoff, err := agent.handleRequest(ctx, protocol.MethodSessionHandoffTerminal,
		mustJSON(t, protocol.SessionHandoffTerminalParams{SessionID: "ses_chat"}))
	if err != nil {
		t.Fatal(err)
	}
	if handoff.(protocol.SessionLaunchResult).Session.ID != "ses_chat" {
		t.Fatalf("handoff = %+v", handoff)
	}

	commands, err := agent.handleRequest(ctx, protocol.MethodSessionCommands,
		mustJSON(t, protocol.SessionCommandsParams{SessionID: "ses_chat"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(commands.(protocol.SessionCommandsResult).Commands) != 1 {
		t.Fatalf("commands = %+v", commands)
	}
	command := commands.(protocol.SessionCommandsResult).Commands[0]
	if command.ArgumentHint != "<target>" || len(command.Aliases) != 1 || !command.Builtin ||
		command.Path != "/fixture/SKILL.md" || command.Scope != "repo" {
		t.Fatalf("command metadata = %+v", command)
	}

	uploaded, err := agent.handleRequest(ctx, protocol.MethodSessionUploadAttachment,
		mustJSON(t, protocol.SessionAttachmentUploadParams{
			SessionID: "ses_chat", Name: "shot.png", Mime: "image/png", Data: protocol.EncodeBase64([]byte("png")),
		}))
	if err != nil {
		t.Fatal(err)
	}
	if uploaded.(protocol.SessionAttachmentUploadResult).Attachment.AttachmentID != "att_fixture" {
		t.Fatalf("uploaded = %+v", uploaded)
	}
	staged, err := agent.handleRequest(ctx, protocol.MethodSessionStageFile,
		mustJSON(t, protocol.SessionStageFileParams{
			SessionID: "ses_chat", Name: "notes.txt", Data: protocol.EncodeBase64([]byte("note")),
		}))
	if err != nil {
		t.Fatal(err)
	}
	if staged.(protocol.SessionStageFileResult).Path != ".icode/drops/notes.txt" {
		t.Fatalf("staged = %+v", staged)
	}
	listed, err := agent.handleRequest(ctx, protocol.MethodSessionAttachments,
		mustJSON(t, protocol.SessionAttachmentsListParams{SessionID: "ses_chat"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.(protocol.SessionAttachmentsListResult).Attachments) != 1 {
		t.Fatalf("attachments = %+v", listed)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodSessionDeleteAttachment,
		mustJSON(t, protocol.SessionAttachmentDeleteParams{SessionID: "ses_chat", AttachmentID: "att_fixture"})); err != nil {
		t.Fatal(err)
	}

	mode := "auto"
	updated, err := agent.handleRequest(ctx, protocol.MethodSessionUpdate, mustJSON(t, protocol.SessionUpdateParams{
		SessionID: "ses_chat", PermissionMode: &mode,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if updated.(protocol.SessionSnapshot).ID != "ses_chat" {
		t.Fatalf("updated = %+v", updated)
	}
	if updated.(protocol.SessionSnapshot).EffectivePermissionMode != "auto" {
		t.Fatalf("effective mode = %+v", updated)
	}
}

func TestChatEventForwarding(t *testing.T) {
	backend := &fakeBackend{}
	agent := &Agent{backend: backend}
	streams := make(chan protocol.StreamEvent, 4)
	serverConns := make(chan *protocol.Conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := protocol.Accept(w, r, protocol.Options{})
		if err != nil {
			return
		}
		serverConns <- conn
	}))
	defer srv.Close()
	client, err := protocol.Dial(context.Background(), "ws"+strings.TrimPrefix(srv.URL, "http"), nil,
		protocol.Options{Streams: func(_ context.Context, event protocol.StreamEvent) {
			streams <- event
		}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseNow()
	var serverConn *protocol.Conn
	select {
	case serverConn = <-serverConns:
	case <-time.After(5 * time.Second):
		t.Fatal("server connection was not accepted")
	}
	defer serverConn.CloseNow()

	event := session.Event{
		Kind: session.EventChat, SessionID: "ses_chat", Ordinal: 7,
		Chat: &session.ChatEvent{
			TurnID: "trn_1", Seq: 3, Type: "message.completed",
			Data: json.RawMessage(`{"messageId":"msg-1","text":"OK"}`),
		},
	}
	streamID := "str_0123456789abcdef0123456789abcdef"
	if err := agent.forwardSessionEvent(context.Background(), serverConn, streamID, event); err != nil {
		t.Fatal(err)
	}
	select {
	case stream := <-streams:
		if stream.StreamID != streamID || stream.Type != protocol.StreamHostEvent {
			t.Fatalf("stream = %+v", stream)
		}
		var hostEvent protocol.HostEvent
		if err := json.Unmarshal(stream.Payload, &hostEvent); err != nil {
			t.Fatal(err)
		}
		if hostEvent.Kind != protocol.HostEventChat || len(hostEvent.Chat) != 1 {
			t.Fatalf("host event = %+v", hostEvent)
		}
		got := hostEvent.Chat[0]
		if got.SessionID != "ses_chat" || got.TurnID != "trn_1" ||
			got.Ordinal != 7 || got.Type != "message.completed" {
			t.Fatalf("chat event = %+v", got)
		}
		if string(got.Data) != `{"messageId":"msg-1","text":"OK"}` {
			t.Fatalf("chat data = %s", got.Data)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("chat event was not forwarded")
	}
}

func TestChatRPCErrorCodes(t *testing.T) {
	for _, tc := range []struct {
		err  error
		code string
	}{
		{session.ErrChatUnavailable, protocol.ErrChatUnavailable},
		{session.ErrNotChatSession, protocol.ErrNotChatSession},
		{session.ErrChatRequestNotFound, protocol.ErrChatRequestNotFound},
		{session.ErrChatRequestResolved, protocol.ErrChatRequestResolved},
		{session.ErrChatTurnNotActive, protocol.ErrChatTurnNotActive},
		{session.ErrChatQueueNotFound, protocol.ErrChatQueueNotFound},
		{session.ErrUnsupportedPermissionMode, protocol.ErrUnsupportedPermissionMode},
	} {
		rpc, ok := hostRPCError(tc.err).(*protocol.RPCError)
		if !ok || rpc.Data == nil || rpc.Data.Code != tc.code {
			t.Fatalf("%v mapped to %+v, want %s", tc.err, rpc, tc.code)
		}
	}
}

func TestLaunchRPCErrorIncludesCause(t *testing.T) {
	rpc, ok := hostRPCError(&session.LaunchError{
		SessionID: "ses_launch",
		Stage:     "spawn",
		Err:       errors.New("spawn EINVAL"),
	}).(*protocol.RPCError)
	if !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrLaunchFailed {
		t.Fatalf("launch error mapped to %+v", rpc)
	}
	if !strings.Contains(rpc.Message, "session launch failed at spawn") ||
		!strings.Contains(rpc.Message, "spawn EINVAL") {
		t.Fatalf("message = %q", rpc.Message)
	}
}

func TestFileIndexRPC(t *testing.T) {
	backend := &fakeBackend{}
	agent := &Agent{backend: backend}
	result, err := agent.handleRequest(context.Background(), protocol.MethodFileIndex,
		mustJSON(t, protocol.FileIndexParams{WorktreeID: "wt_1"}))
	if err != nil {
		t.Fatal(err)
	}
	index, ok := result.(protocol.FileIndexResult)
	if !ok || len(index.Paths) != 2 || index.Paths[0] != "README.md" || index.BuiltAt != 1 {
		t.Fatalf("index = %+v", result)
	}
}

func mustJSON(t *testing.T, value any) json.RawMessage {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}


func TestChatWorkRPCsMapSnapshotsAndStop(t *testing.T) {
	backend := &fakeBackend{
		snapshot: session.Snapshot{ID: "ses_chat", Kind: session.KindChat, State: session.StateLive},
		chatHistory: session.ChatHistoryPage{
			SupportsTaskStop: true,
			Items: []hostdata.ChatItem{{
				Ordinal: 7, TurnID: "turn_1", Kind: "background_task.updated",
				Payload: `{"id":"task_1","state":"working"}`,
			}},
		},
		subagent: session.ChatSubagentHistoryPage{
			HasMore: true,
			Items: []hostdata.ChatItem{{
				Ordinal: 9, TurnID: "turn_1", Kind: "message.completed", AgentID: "agent_1",
				Payload: `{"messageId":"cm1","text":"child","agentId":"agent_1"}`,
			}},
		},
	}
	agent := &Agent{backend: backend}
	ctx := context.Background()

	history, err := agent.handleRequest(ctx, protocol.MethodSessionChatHistory,
		mustJSON(t, protocol.SessionChatHistoryParams{SessionID: "ses_chat", Limit: 10}))
	if err != nil {
		t.Fatal(err)
	}
	historyResult := history.(protocol.SessionChatHistoryResult)
	if !historyResult.SupportsTaskStop || len(historyResult.Items) != 1 ||
		historyResult.Items[0].Kind != "background_task.updated" ||
		string(historyResult.Items[0].Payload) != `{"id":"task_1","state":"working"}` {
		t.Fatalf("history = %+v", historyResult)
	}

	sub, err := agent.handleRequest(ctx, protocol.MethodSessionChatSubagentHistory,
		mustJSON(t, protocol.SessionChatSubagentHistoryParams{
			SessionID: "ses_chat", AgentID: "agent_1", Limit: 5,
		}))
	if err != nil {
		t.Fatal(err)
	}
	subResult := sub.(protocol.SessionChatSubagentHistoryResult)
	if !subResult.HasMore || len(subResult.Items) != 1 ||
		subResult.Items[0].AgentID != "agent_1" || subResult.Items[0].Kind != "message.completed" {
		t.Fatalf("subagent history = %+v", subResult)
	}

	stopped, err := agent.handleRequest(ctx, protocol.MethodSessionStopBackgroundTask,
		mustJSON(t, protocol.SessionStopBackgroundTaskParams{SessionID: "ses_chat", TaskID: "task_1"}))
	if err != nil {
		t.Fatal(err)
	}
	if ok := stopped.(map[string]any)["ok"]; ok != true {
		t.Fatalf("stop result = %+v", stopped)
	}
	if len(backend.stoppedTaskIDs) != 1 || backend.stoppedTaskIDs[0] != "task_1" {
		t.Fatalf("stopped task IDs = %+v", backend.stoppedTaskIDs)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodSessionStopBackgroundTask,
		mustJSON(t, protocol.SessionStopBackgroundTaskParams{SessionID: "ses_chat"})); err != nil {
		t.Fatal(err)
	}
	if len(backend.stoppedTaskIDs) != 2 || backend.stoppedTaskIDs[1] != "" {
		t.Fatalf("stop-all task IDs = %+v", backend.stoppedTaskIDs)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodSessionChatSubagentHistory,
		mustJSON(t, protocol.SessionChatSubagentHistoryParams{SessionID: "ses_chat"})); err == nil {
		t.Fatal("subagent history without an agent ID succeeded")
	}

	backend.stopErr = session.ErrBackgroundTaskUnsupported
	_, err = agent.handleRequest(ctx, protocol.MethodSessionStopBackgroundTask,
		mustJSON(t, protocol.SessionStopBackgroundTaskParams{SessionID: "ses_chat", TaskID: "task_1"}))
	var rpcErr *protocol.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Data == nil ||
		rpcErr.Data.Code != protocol.ErrChatBackgroundTaskUnsupported {
		t.Fatalf("unsupported stop error = %v", err)
	}
}
