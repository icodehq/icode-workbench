package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestBotEndpointsForwardToHost(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	var (
		mu          sync.Mutex
		created     []protocol.BotCreateParams
		updated     []protocol.BotUpdateParams
		createdChat []protocol.BotChatCreateParams
		homeCalls   int
	)
	bot := protocol.BotSnapshot{
		ID: "bot_nova", Name: "Nova", Role: "Chief of Staff", AvatarShape: "orb",
		AvatarColor: "ink", Harness: "claude", PermissionMode: "ask",
		Model: "claude-sonnet-4-5", Instructions: "Keep it short.",
		WorkspacePath: "/data/bots/bot_nova", WorkspaceManaged: true,
	}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodBotList:
					return protocol.BotListResult{Bots: []protocol.BotSnapshot{bot}, WorkspaceRoot: "/data/bots"}, nil
				case protocol.MethodBotGet:
					var request protocol.BotIDParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.BotID == "missing" {
						return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
					}
					return bot, nil
				case protocol.MethodBotCreate:
					var request protocol.BotCreateParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					mu.Lock()
					created = append(created, request)
					mu.Unlock()
					createdBot := bot
					createdBot.Name = request.Name
					createdBot.Harness = request.Harness
					createdBot.Instructions = request.Instructions
					return createdBot, nil
				case protocol.MethodBotUpdate:
					var request protocol.BotUpdateParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					mu.Lock()
					updated = append(updated, request)
					mu.Unlock()
					reply := bot
					if request.Name != nil {
						reply.Name = *request.Name
					}
					return reply, nil
				case protocol.MethodBotDelete:
					return protocol.BotDeleteResult{Deleted: true}, nil
				case protocol.MethodBotChats:
					return protocol.BotChatsResult{Sessions: []protocol.SessionSnapshot{{
						ID: "ses_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
						Kind: "chat", Harness: "claude", State: "live",
					}}}, nil
				case protocol.MethodBotChatHome:
					mu.Lock()
					homeCalls++
					mu.Unlock()
					return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
						ID: "ses_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
						Kind: "chat", Harness: "claude", State: "live",
					}}, nil
				case protocol.MethodBotChatCreate:
					var request protocol.BotChatCreateParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					mu.Lock()
					createdChat = append(createdChat, request)
					mu.Unlock()
					return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
						ID: "ses_side", BotID: request.BotID, Title: request.Title,
						Kind: "chat", Harness: "claude", State: "live",
					}}, nil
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
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID, nil)
		if status == http.StatusOK && strings.Contains(string(body), `"online":true`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("host not online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}

	base := "/v1/hosts/" + hostID + "/bots"
	status, body := adminDo(t, server, http.MethodGet, base, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"id":"bot_nova"`) ||
		!strings.Contains(string(body), `"workspaceRoot":"/data/bots"`) {
		t.Fatalf("list bots: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, base, map[string]any{
		"name": "Nova", "harness": "claude", "permissionMode": "ask", "instructions": "Keep it short.",
	})
	if status != http.StatusOK || !strings.Contains(string(body), `"name":"Nova"`) {
		t.Fatalf("create bot: %d %s", status, body)
	}
	mu.Lock()
	if len(created) != 1 || created[0].Harness != "claude" || created[0].Instructions != "Keep it short." {
		t.Fatalf("create params = %+v", created)
	}
	mu.Unlock()
	status, body = adminDo(t, server, http.MethodPatch, base+"/bot_nova", map[string]any{
		"name": "Nova II", "permissionMode": "auto",
	})
	if status != http.StatusOK || !strings.Contains(string(body), `"name":"Nova II"`) {
		t.Fatalf("update bot: %d %s", status, body)
	}
	mu.Lock()
	if len(updated) != 1 || updated[0].BotID != "bot_nova" || updated[0].Name == nil ||
		*updated[0].Name != "Nova II" || updated[0].PermissionMode == nil || *updated[0].PermissionMode != "auto" {
		t.Fatalf("update params = %+v", updated)
	}
	mu.Unlock()

	status, body = adminDo(t, server, http.MethodGet, base+"/bot_nova/chats", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"botHome":true`) {
		t.Fatalf("list chats: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, base+"/bot_nova/chats/home", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"id":"ses_home"`) {
		t.Fatalf("home chat: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, base+"/bot_nova/chats", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"id":"ses_side"`) {
		t.Fatalf("empty-body chat create: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, base+"/bot_nova/chats", map[string]string{"title": "Notes"})
	if status != http.StatusOK || !strings.Contains(string(body), `"title":"Notes"`) {
		t.Fatalf("titled chat create: %d %s", status, body)
	}
	mu.Lock()
	if len(createdChat) != 2 || createdChat[0].Title != "" || createdChat[1].Title != "Notes" || createdChat[1].BotID != "bot_nova" {
		t.Fatalf("chat create params = %+v", createdChat)
	}
	if homeCalls != 1 {
		t.Fatalf("home calls = %d", homeCalls)
	}
	mu.Unlock()

	status, body = adminDo(t, server, http.MethodGet, base+"/missing", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), `"bot_not_found"`) {
		t.Fatalf("missing bot: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodDelete, base+"/bot_nova", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"deleted":true`) {
		t.Fatalf("delete bot: %d %s", status, body)
	}
}
