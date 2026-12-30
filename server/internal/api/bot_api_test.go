package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

func TestBotEndpointsForwardToHost(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	var (
		mu         sync.Mutex
		created    []protocol.BotCreateParams
		updated    []protocol.BotUpdateParams
		homeCalls  int
		freshCalls int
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
				case protocol.MethodBotChatFresh:
					var request protocol.BotIDParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.BotID != "bot_nova" {
						return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
					}
					mu.Lock()
					freshCalls++
					mu.Unlock()
					return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
						ID: "ses_fresh", BotID: request.BotID, BotHome: true, Title: "Nova",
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
	status, body = adminDo(t, server, http.MethodPost, base+"/bot_nova/chats/fresh", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"id":"ses_fresh"`) {
		t.Fatalf("fresh chat: %d %s", status, body)
	}
	status, _ = adminDo(t, server, http.MethodPost, base+"/bot_nova/chats", nil)
	if status != http.StatusNotFound && status != http.StatusMethodNotAllowed {
		t.Fatalf("side chat create route still exists: %d", status)
	}
	mu.Lock()
	if homeCalls != 1 || freshCalls != 1 {
		t.Fatalf("home calls = %d, fresh calls = %d", homeCalls, freshCalls)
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

func startBotTestHost(t *testing.T, server *httptest.Server, hostID, hostToken string, handler protocol.Handler) *protocol.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{Handler: handler})
	if err != nil {
		t.Fatal(err)
	}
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
			return conn
		}
		if time.Now().After(deadline) {
			t.Fatalf("host not online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestBotUpdateCompatibilityWithOldHost(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	bot := protocol.BotSnapshot{
		ID: "bot_nova", Name: "Nova", Harness: "claude", PermissionMode: "ask",
		WorkspacePath: "/data/bots/bot_nova", WorkspaceManaged: true,
	}
	var (
		mu          sync.Mutex
		updateCalls int
		switchCalls int
		activeChats = []protocol.SessionSnapshot{{
			ID: "ses_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
			Kind: "chat", Harness: "claude", State: "live",
		}}
	)
	conn := startBotTestHost(t, server, hostID, hostToken,
		func(_ context.Context, method string, params json.RawMessage) (any, error) {
			switch method {
			case protocol.MethodBotGet:
				return bot, nil
			case protocol.MethodBotUpdate:
				var request protocol.BotUpdateParams
				if err := protocol.Decode(params, &request); err != nil {
					return nil, err
				}
				mu.Lock()
				updateCalls++
				mu.Unlock()
				reply := bot
				if request.Name != nil {
					reply.Name = *request.Name
				}
				if request.Harness != nil && len(activeChats) == 0 {
					reply.Harness = *request.Harness
				}
				return reply, nil
			case protocol.MethodBotUpdateSwitch:
				mu.Lock()
				switchCalls++
				mu.Unlock()
				return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
			case protocol.MethodBotChats:
				mu.Lock()
				chats := append([]protocol.SessionSnapshot(nil), activeChats...)
				mu.Unlock()
				return protocol.BotChatsResult{Sessions: chats}, nil
			default:
				return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
			}
		})
	defer conn.CloseNow()
	base := "/v1/hosts/" + hostID + "/bots/bot_nova"

	// New API + old host: a normal save still uses flat bot.update.
	status, body := adminDo(t, server, http.MethodPatch, base, map[string]any{"name": "Nova II"})
	if status != http.StatusOK || !strings.Contains(string(body), `"name":"Nova II"`) {
		t.Fatalf("normal save: %d %s", status, body)
	}
	mu.Lock()
	if updateCalls != 1 || switchCalls != 0 {
		t.Fatalf("update=%d switch=%d", updateCalls, switchCalls)
	}
	mu.Unlock()

	// New API + old host: an unconfirmed harness switch with an active chat is
	// rejected before any update reaches the host.
	status, body = adminDo(t, server, http.MethodPatch, base, map[string]any{"harness": "antigravity"})
	if status != http.StatusConflict || !strings.Contains(string(body), `"bot_harness_switch_required"`) {
		t.Fatalf("unconfirmed old-host switch: %d %s", status, body)
	}
	// New API + old host: a confirmed switch fails clearly because the host
	// lacks bot.updateSwitch, and never calls bot.update.
	status, body = adminDo(t, server, http.MethodPatch, base, map[string]any{
		"harness": "antigravity", "confirmHarnessSwitch": true,
	})
	if status != http.StatusServiceUnavailable || !strings.Contains(string(body), `"host_unsupported"`) ||
		!strings.Contains(string(body), "update this host") {
		t.Fatalf("confirmed old-host switch: %d %s", status, body)
	}
	mu.Lock()
	if updateCalls != 1 || switchCalls != 1 {
		t.Fatalf("after switch: update=%d switch=%d", updateCalls, switchCalls)
	}
	// Old host still supports an unconfirmed harness switch when no chat exists.
	activeChats = nil
	mu.Unlock()
	status, body = adminDo(t, server, http.MethodPatch, base, map[string]any{"harness": "codex"})
	if status != http.StatusOK || !strings.Contains(string(body), `"harness":"codex"`) {
		t.Fatalf("empty-chat old-host switch: %d %s", status, body)
	}
	mu.Lock()
	if updateCalls != 2 || switchCalls != 1 {
		t.Fatalf("after empty switch: update=%d switch=%d", updateCalls, switchCalls)
	}
	mu.Unlock()
}

func TestBotUpdateConfirmedSwitchNewHostAndProviderValidation(t *testing.T) {
	app, server, _ := newTestServer(t)
	createdProvider, err := app.providers.Create(context.Background(), ProviderInput{
		Harness: provider.Claude, Name: "Claude provider", BaseURL: "https://example.invalid",
		Model: "claude-sonnet-4-5", APIKey: "sk-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	providerID := createdProvider.ID
	hostID, hostToken := enrollHost(t, server)
	bot := protocol.BotSnapshot{
		ID: "bot_nova", Name: "Nova", Harness: "claude", ProviderID: providerID,
		PermissionMode: "ask", WorkspacePath: "/data/bots/bot_nova", WorkspaceManaged: true,
	}
	var (
		mu          sync.Mutex
		updateCalls int
		switchCalls []protocol.BotUpdateParams
		freshCalls  int
	)
	conn := startBotTestHost(t, server, hostID, hostToken,
		func(_ context.Context, method string, params json.RawMessage) (any, error) {
			switch method {
			case protocol.MethodBotGet:
				return bot, nil
			case protocol.MethodBotUpdate:
				var request protocol.BotUpdateParams
				if err := protocol.Decode(params, &request); err != nil {
					return nil, err
				}
				mu.Lock()
				updateCalls++
				mu.Unlock()
				return bot, nil
			case protocol.MethodBotUpdateSwitch:
				var request protocol.BotUpdateParams
				if err := protocol.Decode(params, &request); err != nil {
					return nil, err
				}
				mu.Lock()
				switchCalls = append(switchCalls, request)
				mu.Unlock()
				updated := bot
				if request.Harness != nil {
					updated.Harness = *request.Harness
				}
				if request.ProviderID != nil {
					updated.ProviderID = *request.ProviderID
				}
				session := protocol.SessionSnapshot{
					ID: "ses_new_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
					Kind: "chat", Harness: updated.Harness, State: "live",
				}
				return protocol.BotUpdateResult{Bot: updated, Session: &session}, nil
			case protocol.MethodBotChatFresh:
				mu.Lock()
				freshCalls++
				mu.Unlock()
				return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
					ID: "ses_fresh", BotID: "bot_nova", BotHome: true, Kind: "chat",
					Harness: bot.Harness, State: "live",
				}}, nil
			default:
				return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
			}
		})
	defer conn.CloseNow()
	base := "/v1/hosts/" + hostID + "/bots/bot_nova"

	// Harness change while retaining the old Claude provider is rejected.
	status, body := adminDo(t, server, http.MethodPatch, base, map[string]any{
		"harness": "antigravity", "confirmHarnessSwitch": true,
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), `"provider_invalid"`) ||
		!strings.Contains(string(body), "does not match agent") {
		t.Fatalf("stale provider switch: %d %s", status, body)
	}
	// Explicit mismatched provider is rejected too.
	status, body = adminDo(t, server, http.MethodPatch, base, map[string]any{
		"harness": "antigravity", "providerId": providerID, "confirmHarnessSwitch": true,
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), `"provider_invalid"`) {
		t.Fatalf("explicit mismatched provider: %d %s", status, body)
	}
	mu.Lock()
	if updateCalls != 0 || len(switchCalls) != 0 {
		t.Fatalf("rejected requests reached host: update=%d switch=%d", updateCalls, len(switchCalls))
	}
	mu.Unlock()

	// Clearing the provider allows the confirmed switch through bot.updateSwitch.
	status, body = adminDo(t, server, http.MethodPatch, base, map[string]any{
		"harness": "antigravity", "providerId": "", "confirmHarnessSwitch": true,
	})
	if status != http.StatusOK || !strings.Contains(string(body), `"harness":"antigravity"`) ||
		!strings.Contains(string(body), `"id":"ses_new_home"`) {
		t.Fatalf("confirmed switch: %d %s", status, body)
	}
	mu.Lock()
	if len(switchCalls) != 1 || !switchCalls[0].ConfirmHarnessSwitch || switchCalls[0].ProviderID == nil ||
		*switchCalls[0].ProviderID != "" {
		t.Fatalf("switch params = %+v", switchCalls)
	}
	if updateCalls != 0 {
		t.Fatalf("normal update called during switch: %d", updateCalls)
	}
	mu.Unlock()

	// Repair (chats/fresh) on a legacy inconsistent bot with a stale provider
	// fails clearly before reaching the host.
	bot.Harness = "antigravity"
	bot.ProviderID = providerID
	status, body = adminDo(t, server, http.MethodPost, base+"/chats/fresh", nil)
	if status != http.StatusBadRequest || !strings.Contains(string(body), `"provider_invalid"`) ||
		!strings.Contains(string(body), "Bot settings") {
		t.Fatalf("stale repair: %d %s", status, body)
	}
	mu.Lock()
	if freshCalls != 0 {
		t.Fatalf("stale repair reached host: %d", freshCalls)
	}
	mu.Unlock()
}

func TestBotUpdateHarnessSwitchGrantsRetainedMatchingProvider(t *testing.T) {
	app, server, _ := newTestServer(t)
	createdProvider, err := app.providers.Create(context.Background(), ProviderInput{
		Harness: provider.Claude, Name: "Claude provider", BaseURL: "https://example.invalid",
		Model: "claude-sonnet-4-5", APIKey: "sk-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	hostID, hostToken := enrollHost(t, server)
	bot := protocol.BotSnapshot{
		ID: "bot_nova", Name: "Nova", Harness: "antigravity", ProviderID: createdProvider.ID,
		PermissionMode: "ask", WorkspacePath: "/data/bots/bot_nova", WorkspaceManaged: true,
	}
	conn := startBotTestHost(t, server, hostID, hostToken,
		func(_ context.Context, method string, params json.RawMessage) (any, error) {
			switch method {
			case protocol.MethodBotGet:
				return bot, nil
			case protocol.MethodBotUpdateSwitch:
				var request protocol.BotUpdateParams
				if err := protocol.Decode(params, &request); err != nil {
					return nil, err
				}
				updated := bot
				if request.Harness != nil {
					updated.Harness = *request.Harness
				}
				return protocol.BotUpdateResult{Bot: updated}, nil
			default:
				return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
			}
		})
	defer conn.CloseNow()
	status, body := adminDo(t, server, http.MethodPatch, "/v1/hosts/"+hostID+"/bots/bot_nova", map[string]any{
		"harness": "claude", "confirmHarnessSwitch": true,
	})
	if status != http.StatusOK || !strings.Contains(string(body), `"harness":"claude"`) {
		t.Fatalf("retained provider switch: %d %s", status, body)
	}
	hc, ok := app.hosts.Connection(hostID)
	if !ok {
		t.Fatal("host not online")
	}
	hc.mu.Lock()
	expiry, granted := hc.grants[createdProvider.ID]
	hc.mu.Unlock()
	if !granted || expiry.IsZero() {
		t.Fatalf("retained provider was not granted to host: %+v", hc.grants)
	}
}

func TestOldAPIDecodesNewHostFlatUpdateResult(t *testing.T) {
	// Old APIs decode bot.update as a flat BotSnapshot; new hosts keep that
	// shape for the ordinary update method.
	flat, err := json.Marshal(protocol.BotSnapshot{
		ID: "bot_nova", Name: "Nova II", Harness: "claude", PermissionMode: "auto",
		WorkspacePath: "/data/bots/bot_nova", WorkspaceManaged: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	var decoded protocol.BotSnapshot
	if err := protocol.Decode(flat, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.ID != "bot_nova" || decoded.Name != "Nova II" || decoded.Harness != "claude" ||
		decoded.PermissionMode != "auto" {
		t.Fatalf("decoded = %+v", decoded)
	}
}
