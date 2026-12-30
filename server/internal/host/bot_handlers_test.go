package host

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

type botTestChatRuntime struct {
	adapters []session.ChatAdapterInfo
}

func (r botTestChatRuntime) Start(context.Context) error { return nil }
func (r botTestChatRuntime) Adapters() []session.ChatAdapterInfo {
	return r.adapters
}
func (r botTestChatRuntime) Open(context.Context, session.ChatOpenRequest) (session.ChatSession, error) {
	return nil, errors.New("unused")
}
func (r botTestChatRuntime) Resume(context.Context, session.ChatOpenRequest) (session.ChatSession, error) {
	return nil, errors.New("unused")
}
func (r botTestChatRuntime) Close(context.Context) error { return nil }

type botTestWorktrees struct{}

func (botTestWorktrees) ResolveForSession(context.Context, string) (session.WorktreeTarget, error) {
	return session.WorktreeTarget{}, errors.New("unused")
}

func (botTestWorktrees) ResolveSessionDirectory(context.Context, string, string) (hostdata.WorktreeDirectory, error) {
	return hostdata.WorktreeDirectory{}, errors.New("unused")
}

func botTestAgent(t *testing.T) *Agent {
	t.Helper()
	return botTestAgentWithProvider(t, nil)
}

func botTestAgentWithProvider(t *testing.T, providerHarness map[string]string) *Agent {
	t.Helper()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chat := botTestChatRuntime{adapters: []session.ChatAdapterInfo{
		{
			Harness: "claude",
			PermissionModes: []session.ChatPermissionMode{
				session.ChatPermissionAsk, session.ChatPermissionAcceptEdits,
				session.ChatPermissionAuto, session.ChatPermissionFullAccess,
			},
			Instructions: true,
		},
		{
			Harness: "codex",
			PermissionModes: []session.ChatPermissionMode{
				session.ChatPermissionAsk, session.ChatPermissionAuto, session.ChatPermissionFullAccess,
			},
		},
		{Harness: "pi", PermissionModes: nil},
		{
			Harness: "antigravity",
			PermissionModes: []session.ChatPermissionMode{
				session.ChatPermissionAsk, session.ChatPermissionFullAccess,
			},
			Instructions: true,
		},
	}}
	service, err := session.New(session.Options{
		DataDir: dataDir, Store: store, Chat: chat, Worktrees: botTestWorktrees{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	var resolveProvider func(ctx context.Context, providerID string) (string, error)
	if providerHarness != nil {
		resolveProvider = func(_ context.Context, providerID string) (string, error) {
			harness, ok := providerHarness[providerID]
			if !ok {
				return "", errors.New("provider not found: " + providerID)
			}
			return harness, nil
		}
	}
	botService, err := bot.New(bot.Options{
		Store: store, DataDir: dataDir, ProviderHarness: resolveProvider,
	})
	if err != nil {
		t.Fatal(err)
	}
	botService.AttachSessions(service)
	return &Agent{store: store, service: service, bot: botService}
}

func TestValidateBotHarness(t *testing.T) {
	agent := botTestAgent(t)
	ctx := context.Background()
	if err := agent.validateBotHarness(ctx, "claude", "ask", true); err != nil {
		t.Fatalf("claude ask: %v", err)
	}
	if err := agent.validateBotHarness(ctx, "codex", "auto", false); err != nil {
		t.Fatalf("codex auto: %v", err)
	}
	rpcError := func(err error) *protocol.RPCError {
		rpc, ok := err.(*protocol.RPCError)
		if !ok || rpc.Data == nil {
			t.Fatalf("error = %#v", err)
		}
		return rpc
	}
	if rpc := rpcError(agent.validateBotHarness(ctx, "codex", "accept-edits", false)); rpc.Data.Code != protocol.ErrUnsupportedPermissionMode {
		t.Fatalf("codex accept-edits = %+v", rpc)
	}
	if rpc := rpcError(agent.validateBotHarness(ctx, "codex", "ask", true)); rpc.Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("codex instructions = %+v", rpc)
	}
	if err := agent.validateBotHarness(ctx, "pi", "full-access", false); err != nil {
		t.Fatalf("pi full-access should rely on server fallback: %v", err)
	}
	if rpc := rpcError(agent.validateBotHarness(ctx, "pi", "ask", false)); rpc.Data.Code != protocol.ErrUnsupportedPermissionMode {
		t.Fatalf("pi ask = %+v", rpc)
	}
	if rpc := rpcError(agent.validateBotHarness(ctx, "missing", "ask", false)); rpc.Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("missing harness = %+v", rpc)
	}
}

func TestBotHandlersCreateGetUpdateList(t *testing.T) {
	agent := botTestAgent(t)
	ctx := context.Background()
	created, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Nova", Role: "Chief of Staff", AvatarShape: "orb", AvatarColor: "cobalt",
		Harness: "claude", PermissionMode: "ask", Model: "claude-opus-4-1",
		Instructions: "Keep it short.",
	}))
	if err != nil {
		t.Fatal(err)
	}
	snapshot := created.(protocol.BotSnapshot)
	if snapshot.ID != "bot_nova" || snapshot.Name != "Nova" || snapshot.Instructions != "Keep it short." {
		t.Fatalf("created = %+v", snapshot)
	}
	got, err := agent.handleRequest(ctx, protocol.MethodBotGet, mustJSON(t, protocol.BotIDParams{BotID: snapshot.ID}))
	if err != nil || got.(protocol.BotSnapshot).Model != "claude-opus-4-1" {
		t.Fatalf("get = %+v, %v", got, err)
	}
	name := "Nova II"
	mode := "auto"
	updated, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: snapshot.ID, Name: &name, PermissionMode: &mode,
	}))
	if err != nil || updated.(protocol.BotSnapshot).Name != "Nova II" || updated.(protocol.BotSnapshot).PermissionMode != "auto" {
		t.Fatalf("update = %+v, %v", updated, err)
	}
	listed, err := agent.handleRequest(ctx, protocol.MethodBotList, mustJSON(t, struct{}{}))
	if err != nil {
		t.Fatal(err)
	}
	list := listed.(protocol.BotListResult)
	if len(list.Bots) != 1 || list.WorkspaceRoot == "" {
		t.Fatalf("list = %+v", list)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: snapshot.ID, Instructions: stringPtr("custom"), Harness: stringPtr("codex"),
	})); err == nil || !strings.Contains(err.(*protocol.RPCError).Data.Code, "invalid") {
		t.Fatalf("codex instructions update = %v", err)
	}
}

func stringPtr(value string) *string { return &value }

func TestBotChatFreshRequiresBot(t *testing.T) {
	agent := botTestAgent(t)
	ctx := context.Background()
	_, err := agent.handleRequest(ctx, protocol.MethodBotChatFresh, mustJSON(t, protocol.BotIDParams{BotID: "missing"}))
	rpc, ok := err.(*protocol.RPCError)
	if !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrBotNotFound {
		t.Fatalf("fresh missing bot error = %#v", err)
	}
}

func TestBotRPCErrorCodes(t *testing.T) {
	for _, tc := range []struct {
		err  error
		code string
	}{
		{bot.ErrNotFound, protocol.ErrBotNotFound},
		{bot.ErrWorkspaceInUse, protocol.ErrBotConflict},
		{bot.ErrWorkspaceChange, protocol.ErrBotConflict},
		{bot.ErrHarnessSwitchConfirmation, protocol.ErrBotHarnessConfirmRequired},
		{bot.ErrChatStarting, protocol.ErrSessionStarting},
		{bot.ErrProviderInvalid, protocol.ErrProviderInvalid},
		{bot.ErrInvalidRequest, protocol.ErrInvalidRequest},
		{bot.ErrSessionsUnavailable, protocol.ErrChatUnavailable},
	} {
		rpc, ok := hostRPCError(tc.err).(*protocol.RPCError)
		if !ok || rpc.Data == nil || rpc.Data.Code != tc.code {
			t.Fatalf("%v mapped to %+v, want %s", tc.err, rpc, tc.code)
		}
	}
	change := hostRPCError(bot.ErrWorkspaceChange).(*protocol.RPCError)
	if !strings.Contains(change.Message, "cannot change") {
		t.Fatalf("workspace change message = %q", change.Message)
	}
	conflict := hostRPCError(bot.ErrWorkspaceInUse).(*protocol.RPCError)
	if !strings.Contains(conflict.Message, "already used") {
		t.Fatalf("workspace in use message = %q", conflict.Message)
	}
}

func TestBotHandlersUpdateKeepsFlatResultAndSwitchReturnsResult(t *testing.T) {
	agent := botTestAgent(t)
	ctx := context.Background()
	created, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Nova", Harness: "claude", PermissionMode: "ask",
	}))
	if err != nil {
		t.Fatal(err)
	}
	botID := created.(protocol.BotSnapshot).ID
	name := "Nova II"
	updated, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: botID, Name: &name,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if snapshot, ok := updated.(protocol.BotSnapshot); !ok || snapshot.Name != "Nova II" {
		t.Fatalf("normal update result = %#v", updated)
	}
	harness := "antigravity"
	switched, err := agent.handleRequest(ctx, protocol.MethodBotUpdateSwitch, mustJSON(t, protocol.BotUpdateParams{
		BotID: botID, Harness: &harness, PermissionMode: stringPtr("full-access"), ConfirmHarnessSwitch: true,
	}))
	if err != nil {
		t.Fatal(err)
	}
	result, ok := switched.(protocol.BotUpdateResult)
	if !ok || result.Bot.Harness != "antigravity" || result.Session != nil {
		t.Fatalf("switch result = %#v", switched)
	}
	// The legacy method never replaces active chats, even if a client sends
	// the confirmation flag to it.
	now := time.Now().UTC()
	if err := agent.store.Sessions().Insert(ctx, hostdata.Session{
		ID: "ses_switch_home", BotID: botID, BotHome: true, Title: "Nova II",
		Kind: hostdata.SessionKindChat, Harness: "antigravity", State: hostdata.SessionStateExited,
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	harness = "claude"
	_, err = agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: botID, Harness: &harness, ConfirmHarnessSwitch: true,
	}))
	rpc, ok := err.(*protocol.RPCError)
	if !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrBotHarnessConfirmRequired {
		t.Fatalf("legacy update active switch = %#v", err)
	}
	stored, err := agent.bot.Get(ctx, botID)
	if err != nil || stored.Harness != "antigravity" {
		t.Fatalf("bot changed by legacy method: %+v, %v", stored, err)
	}
}

func TestBotHandlersSwitchRejectsStaleProviderBeforeChanging(t *testing.T) {
	agent := botTestAgentWithProvider(t, map[string]string{"prov_claude": "claude"})
	ctx := context.Background()
	created, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Stale", Harness: "claude", ProviderID: "prov_claude", PermissionMode: "ask",
	}))
	if err != nil {
		t.Fatal(err)
	}
	botID := created.(protocol.BotSnapshot).ID
	now := time.Now().UTC()
	home := hostdata.Session{
		ID: "ses_stale_home", BotID: botID, BotHome: true, Title: "Stale",
		Kind: hostdata.SessionKindChat, Harness: "claude", State: hostdata.SessionStateExited,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := agent.store.Sessions().Insert(ctx, home); err != nil {
		t.Fatal(err)
	}
	harness := "antigravity"
	_, err = agent.handleRequest(ctx, protocol.MethodBotUpdateSwitch, mustJSON(t, protocol.BotUpdateParams{
		BotID: botID, Harness: &harness, ConfirmHarnessSwitch: true,
	}))
	rpc, ok := err.(*protocol.RPCError)
	if !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrProviderInvalid {
		t.Fatalf("stale provider switch = %#v", err)
	}
	if !strings.Contains(rpc.Message, "does not match agent") {
		t.Fatalf("message = %q", rpc.Message)
	}
	stored, err := agent.bot.Get(ctx, botID)
	if err != nil || stored.Harness != "claude" || stored.ProviderID != "prov_claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	chats, err := agent.bot.Chats(ctx, botID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived || chats[0].State != session.StateExited {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
}

func TestBotHandlersPromptSpriteAvatar(t *testing.T) {
	agent := botTestAgent(t)
	ctx := context.Background()
	created, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Atlas", AvatarSprite: "plus", AvatarAccent: "slate",
		Harness: "claude", PermissionMode: "ask",
	}))
	if err != nil {
		t.Fatal(err)
	}
	snapshot := created.(protocol.BotSnapshot)
	if snapshot.AvatarSprite != "plus" || snapshot.AvatarAccent != "slate" {
		t.Fatalf("created avatar = %s/%s", snapshot.AvatarSprite, snapshot.AvatarAccent)
	}
	if snapshot.AvatarShape == "" || snapshot.AvatarColor == "" {
		t.Fatalf("legacy mirror missing: %+v", snapshot)
	}
	sprite := "at"
	accent := "teal"
	updated, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: snapshot.ID, AvatarSprite: &sprite, AvatarAccent: &accent,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if got := updated.(protocol.BotSnapshot); got.AvatarSprite != "at" || got.AvatarAccent != "teal" {
		t.Fatalf("updated avatar = %s/%s", got.AvatarSprite, got.AvatarAccent)
	}
	bad := "not-a-sprite"
	if _, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: snapshot.ID, AvatarSprite: &bad,
	})); err == nil || err.(*protocol.RPCError).Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("invalid sprite update = %v", err)
	}
	// Old-client legacy update keeps legacy fields and derives a sprite.
	shape := "cloud"
	color := "rose"
	legacy, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, mustJSON(t, protocol.BotUpdateParams{
		BotID: snapshot.ID, AvatarShape: &shape, AvatarColor: &color,
	}))
	if err != nil {
		t.Fatal(err)
	}
	legacySnapshot := legacy.(protocol.BotSnapshot)
	if legacySnapshot.AvatarShape != "cloud" || legacySnapshot.AvatarColor != "rose" {
		t.Fatalf("legacy fields = %s/%s", legacySnapshot.AvatarShape, legacySnapshot.AvatarColor)
	}
	if legacySnapshot.AvatarSprite == "" || legacySnapshot.AvatarAccent == "" {
		t.Fatalf("legacy update did not derive sprite: %+v", legacySnapshot)
	}
	// Old-host style create (legacy fields only) still returns a new sprite.
	oldClient, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Nova", AvatarShape: "orb", AvatarColor: "cobalt",
		Harness: "claude", PermissionMode: "ask",
	}))
	if err != nil {
		t.Fatal(err)
	}
	oldSnapshot := oldClient.(protocol.BotSnapshot)
	if oldSnapshot.AvatarSprite != "glob" || oldSnapshot.AvatarAccent != "cobalt" {
		t.Fatalf("old-client create avatar = %s/%s", oldSnapshot.AvatarSprite, oldSnapshot.AvatarAccent)
	}
}

func TestBotHandlersManageBotsAndLineage(t *testing.T) {
	agent := botTestAgent(t)
	ctx := context.Background()
	created, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Yancy", Harness: "claude", PermissionMode: "accept-edits",
	}))
	if err != nil {
		t.Fatal(err)
	}
	snapshot := created.(protocol.BotSnapshot)
	if snapshot.ManageBots == nil || snapshot.ManageBots.Enabled ||
		snapshot.ManageBots.MaxSubBots != protocol.DefaultBotMaxSubBots ||
		snapshot.ManageBots.MaxDepth != protocol.DefaultBotMaxDepth {
		t.Fatalf("default manageBots = %+v", snapshot.ManageBots)
	}
	if snapshot.CreatedBy != nil {
		t.Fatalf("owner-created lineage = %+v", snapshot.CreatedBy)
	}
	child, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Scout", Harness: "claude", PermissionMode: "ask",
		ManageBots: &protocol.BotManageBots{Enabled: false, MaxSubBots: 5, MaxDepth: 1},
		CreatedBy:  &protocol.BotLineage{HostID: "hst_1", BotID: snapshot.ID},
	}))
	if err != nil {
		t.Fatal(err)
	}
	childSnapshot := child.(protocol.BotSnapshot)
	if childSnapshot.CreatedBy == nil || childSnapshot.CreatedBy.HostID != "hst_1" ||
		childSnapshot.CreatedBy.BotID != snapshot.ID || childSnapshot.ManageBots.Enabled {
		t.Fatalf("child = %+v", childSnapshot)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Bad Child", Harness: "claude", PermissionMode: "ask",
		ManageBots: &protocol.BotManageBots{Enabled: true, MaxSubBots: 5, MaxDepth: 1},
		CreatedBy:  &protocol.BotLineage{HostID: "hst_1", BotID: snapshot.ID},
	})); err == nil || err.(*protocol.RPCError).Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("enabled child = %v", err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Too Many", Harness: "claude", PermissionMode: "ask",
		ManageBots: &protocol.BotManageBots{Enabled: false, MaxSubBots: 21, MaxDepth: 1},
	})); err == nil || err.(*protocol.RPCError).Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("maxSubBots 21 = %v", err)
	}

	// Owner update wires the capability; a partial JSON PATCH keeps quotas.
	raw := `{"botId":"` + snapshot.ID + `","manageBots":{"enabled":true,"maxSubBots":3,"maxDepth":1}}`
	updated, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, json.RawMessage(raw))
	if err != nil {
		t.Fatal(err)
	}
	updatedSnapshot := updated.(protocol.BotSnapshot)
	if updatedSnapshot.ManageBots == nil || !updatedSnapshot.ManageBots.Enabled ||
		updatedSnapshot.ManageBots.MaxSubBots != 3 || updatedSnapshot.ManageBots.MaxDepth != 1 {
		t.Fatalf("updated manageBots = %+v", updatedSnapshot.ManageBots)
	}
	partialRaw := `{"botId":"` + snapshot.ID + `","manageBots":{"enabled":false}}`
	partial, err := agent.handleRequest(ctx, protocol.MethodBotUpdate, json.RawMessage(partialRaw))
	if err != nil {
		t.Fatal(err)
	}
	partialSnapshot := partial.(protocol.BotSnapshot)
	if partialSnapshot.ManageBots == nil || partialSnapshot.ManageBots.Enabled ||
		partialSnapshot.ManageBots.MaxSubBots != 3 || partialSnapshot.ManageBots.MaxDepth != 1 {
		t.Fatalf("partial manageBots = %+v", partialSnapshot.ManageBots)
	}
}
