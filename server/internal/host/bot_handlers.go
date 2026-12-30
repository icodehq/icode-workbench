package host

import (
	"context"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func toWireBot(value hostdata.Bot) protocol.BotSnapshot {
	snapshot := protocol.BotSnapshot{
		ID: value.ID, Name: value.Name, Role: value.Role,
		AvatarShape: value.AvatarShape, AvatarColor: value.AvatarColor,
		AvatarSprite: value.AvatarSprite, AvatarAccent: value.AvatarAccent,
		Harness: value.Harness, ProviderID: value.ProviderID,
		PermissionMode: value.PermissionMode, Model: value.Model,
		Instructions: value.Instructions, WorkspacePath: value.WorkspacePath,
		WorkspaceManaged:     value.WorkspaceManaged,
		CoordinatorApprovals: value.CoordinatorApprovals,
		ManageBots: &protocol.BotManageBots{
			Enabled: value.ManageBotsEnabled, MaxSubBots: value.ManageBotsMaxSubBots,
			MaxDepth: value.ManageBotsMaxDepth,
		},
		CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
	}
	if value.CreatedByHostID != "" && value.CreatedByBotID != "" {
		snapshot.CreatedBy = &protocol.BotLineage{HostID: value.CreatedByHostID, BotID: value.CreatedByBotID}
	}
	return snapshot
}

func botManageBotsFromWire(value *protocol.BotManageBots, current protocol.BotManageBots) (bot.ManageBotsInput, bool) {
	if value == nil {
		return bot.ManageBotsInput{}, false
	}
	resolved := value.Resolve(current)
	return bot.ManageBotsInput{
		Enabled: resolved.Enabled, MaxSubBots: resolved.MaxSubBots, MaxDepth: resolved.MaxDepth,
	}, true
}

func botLineageFromWire(value *protocol.BotLineage) *bot.LineageInput {
	if value == nil {
		return nil
	}
	return &bot.LineageInput{HostID: value.HostID, BotID: value.BotID}
}

func (a *Agent) botService() (*bot.Service, error) {
	if a.bot == nil {
		return nil, protocol.Errorf(protocol.ErrHostUnsupported, "bots are unavailable on this host")
	}
	return a.bot, nil
}

func (a *Agent) validateBotHarness(ctx context.Context, harness, permissionMode string, hasInstructions bool) error {
	if a.service == nil {
		return nil
	}
	var info session.ChatAdapterInfo
	found := false
	for _, adapter := range a.service.ChatAdapters() {
		if adapter.Harness == harness {
			info = adapter
			found = true
			break
		}
	}
	if !found {
		return protocol.Errorf(protocol.ErrInvalidRequest, "harness does not support chat: "+harness)
	}
	supportedMode := false
	for _, mode := range info.PermissionModes {
		if string(mode) == permissionMode {
			supportedMode = true
			break
		}
	}
	if !supportedMode && !(len(info.PermissionModes) == 0 && permissionMode == "full-access") {
		return protocol.Errorf(protocol.ErrUnsupportedPermissionMode, "permission mode is not supported by this harness: "+permissionMode)
	}
	if hasInstructions && !info.Instructions {
		return protocol.Errorf(protocol.ErrInvalidRequest, "harness does not support instructions: "+harness)
	}
	return nil
}

func (a *Agent) handleBotList(ctx context.Context) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	bots, err := service.List(ctx)
	if err != nil {
		return nil, hostRPCError(err)
	}
	out := make([]protocol.BotSnapshot, 0, len(bots))
	for _, rec := range bots {
		out = append(out, toWireBot(rec))
	}
	return protocol.BotListResult{Bots: out, WorkspaceRoot: service.WorkspaceRoot()}, nil
}

func (a *Agent) handleBotGet(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotIDParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid bot ID")
	}
	rec, err := service.Get(ctx, request.BotID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireBot(rec), nil
}

func (a *Agent) handleBotCreate(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotCreateParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid create bot request")
	}
	mode := strings.TrimSpace(request.PermissionMode)
	if mode == "" {
		mode = "ask"
	}
	if err := a.validateBotHarness(ctx, request.Harness, mode, strings.TrimSpace(request.Instructions) != ""); err != nil {
		return nil, err
	}
	manageBots, hasManageBots := botManageBotsFromWire(request.ManageBots, protocol.DefaultBotManageBots())
	var manageInput *bot.ManageBotsInput
	if hasManageBots {
		manageInput = &manageBots
	}
	rec, err := service.Create(ctx, bot.CreateInput{
		Name: request.Name, Role: request.Role, AvatarShape: request.AvatarShape,
		AvatarColor: request.AvatarColor, AvatarSprite: request.AvatarSprite,
		AvatarAccent: request.AvatarAccent, Harness: request.Harness,
		ProviderID: request.ProviderID, PermissionMode: mode, Model: request.Model,
		Instructions: request.Instructions, WorkspacePath: request.WorkspacePath,
		CoordinatorApprovals: request.CoordinatorApprovals,
		ManageBots:           manageInput, CreatedBy: botLineageFromWire(request.CreatedBy),
	})
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireBot(rec), nil
}

func (a *Agent) validateBotUpdateRequest(ctx context.Context, request protocol.BotUpdateParams, rec hostdata.Bot) error {
	harness := rec.Harness
	if request.Harness != nil {
		harness = strings.TrimSpace(*request.Harness)
	}
	mode := rec.PermissionMode
	if request.PermissionMode != nil {
		mode = strings.TrimSpace(*request.PermissionMode)
	}
	instructions := rec.Instructions
	if request.Instructions != nil {
		instructions = *request.Instructions
	}
	return a.validateBotHarness(ctx, harness, mode, strings.TrimSpace(instructions) != "")
}

func botUpdateInput(request protocol.BotUpdateParams, rec hostdata.Bot, confirm bool) bot.UpdateInput {
	input := bot.UpdateInput{
		Name: request.Name, Role: request.Role, AvatarShape: request.AvatarShape,
		AvatarColor: request.AvatarColor, AvatarSprite: request.AvatarSprite,
		AvatarAccent: request.AvatarAccent, Harness: request.Harness,
		ProviderID: request.ProviderID, PermissionMode: request.PermissionMode,
		Model: request.Model, Instructions: request.Instructions,
		WorkspacePath:        request.WorkspacePath,
		CoordinatorApprovals: request.CoordinatorApprovals,
		ConfirmHarnessSwitch: confirm,
	}
	current := protocol.BotManageBots{
		Enabled: rec.ManageBotsEnabled, MaxSubBots: rec.ManageBotsMaxSubBots,
		MaxDepth: rec.ManageBotsMaxDepth,
	}
	if manage, ok := botManageBotsFromWire(request.ManageBots, current); ok {
		input.ManageBots = &manage
	}
	return input
}

// handleBotUpdate keeps the original flat BotSnapshot result for compatibility
// with older APIs. It never replaces active chats; a confirmed harness switch
// goes through handleBotUpdateSwitch instead.
func (a *Agent) handleBotUpdate(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotUpdateParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid update bot request")
	}
	rec, err := service.Get(ctx, request.BotID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if err := a.validateBotUpdateRequest(ctx, request, rec); err != nil {
		return nil, err
	}
	updated, err := service.Update(ctx, request.BotID, botUpdateInput(request, rec, false))
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireBot(updated.Bot), nil
}

// handleBotUpdateSwitch performs the confirmed harness switch and returns the
// updated Bot plus the replacement Home chat when one was created.
func (a *Agent) handleBotUpdateSwitch(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotUpdateParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid switch bot request")
	}
	rec, err := service.Get(ctx, request.BotID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if err := a.validateBotUpdateRequest(ctx, request, rec); err != nil {
		return nil, err
	}
	updated, err := service.Update(ctx, request.BotID, botUpdateInput(request, rec, true))
	if err != nil {
		return nil, hostRPCError(err)
	}
	out := protocol.BotUpdateResult{Bot: toWireBot(updated.Bot)}
	if updated.Session != nil {
		snapshot := toWireSession(*updated.Session)
		out.Session = &snapshot
	}
	return out, nil
}

func (a *Agent) handleBotDelete(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotIDParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid bot ID")
	}
	if err := service.Delete(ctx, request.BotID); err != nil {
		return nil, hostRPCError(err)
	}
	return protocol.BotDeleteResult{Deleted: true}, nil
}

func (a *Agent) handleBotChats(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotIDParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid bot ID")
	}
	chats, err := service.Chats(ctx, request.BotID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	out := make([]protocol.SessionSnapshot, 0, len(chats))
	for _, snap := range chats {
		out = append(out, toWireSession(snap))
	}
	return protocol.BotChatsResult{Sessions: out}, nil
}

func (a *Agent) handleBotChatHome(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotIDParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid bot ID")
	}
	snap, err := service.EnsureHomeChat(ctx, request.BotID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return protocol.SessionLaunchResult{Session: toWireSession(snap)}, nil
}

func (a *Agent) handleBotChatFresh(ctx context.Context, params []byte) (any, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	var request protocol.BotIDParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid fresh chat request")
	}
	result, err := service.StartFresh(ctx, request.BotID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireLaunch(result), nil
}
