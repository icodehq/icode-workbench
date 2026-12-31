package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	maxBotsPerHost          = 20
	botChatReadDefaultLimit = 50
	botChatReadMaxLimit     = 200
)

var botUpdateOneWayDoorFields = map[string]bool{
	"permissionMode":       true,
	"harness":              true,
	"providerId":           true,
	"workspacePath":        true,
	"coordinatorApprovals": true,
	"confirmHarnessSwitch": true,
}

var botUpdateAllowedFields = map[string]bool{
	"name": true, "role": true, "instructions": true, "model": true,
}

func readBotCLIJSONObject(r *http.Request) (map[string]json.RawMessage, error) {
	data, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBody+1))
	if err != nil {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "invalid request body")
	}
	if len(data) > maxRequestBody {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "request body is too large")
	}
	if strings.TrimSpace(string(data)) == "" {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "request body is required")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "invalid JSON: "+err.Error())
	}
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	return fields, nil
}

func decodeBotCLIStringField(raw json.RawMessage, key string) (string, error) {
	if strings.TrimSpace(string(raw)) == "null" {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, fmt.Sprintf("field %q must be a string", key))
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, fmt.Sprintf("field %q must be a string", key))
	}
	return value, nil
}

func sortedRawFieldKeys(fields map[string]json.RawMessage) []string {
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

type botSupervisor struct {
	auth botCLIAuth
	conn *HostConn
	self protocol.BotSnapshot
}

func effectiveBotManageBots(value *protocol.BotManageBots) protocol.BotManageBots {
	defaults := protocol.DefaultBotManageBots()
	if value == nil {
		return defaults
	}
	return *value
}

func requestedBotHost(r *http.Request) string {
	if host := strings.TrimSpace(r.URL.Query().Get("host")); host != "" {
		return host
	}
	return strings.TrimSpace(r.URL.Query().Get("hostId"))
}

func permissionModeRank(mode string) (int, bool) {
	switch mode {
	case "ask":
		return 1, true
	case "accept-edits":
		return 2, true
	case "auto":
		return 3, true
	case "full-access":
		return 4, true
	default:
		return 0, false
	}
}

func (s *Server) resolveBotSupervisor(w http.ResponseWriter, r *http.Request) (*botSupervisor, bool) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return nil, false
	}
	if requested := requestedBotHost(r); requested != "" && requested != auth.HostID {
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			"permission denied: bot management is limited to the bot's own host")
		return nil, false
	}
	conn, ok := s.hosts.Connection(auth.HostID)
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "the bot's host is offline")
		return nil, false
	}
	var self protocol.BotSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: auth.BotID}, &self, 15*time.Second); err != nil {
		if rpcErrorCode(err) == protocol.ErrBotNotFound {
			writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
				"permission denied: this bot cannot manage bots")
			return nil, false
		}
		writeMappedError(w, r, err)
		return nil, false
	}
	manage := effectiveBotManageBots(self.ManageBots)
	if !manage.Enabled {
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			"permission denied: this bot cannot manage bots; enable Can manage bots in Bot settings")
		return nil, false
	}
	self.ManageBots = &manage
	return &botSupervisor{auth: auth, conn: conn, self: self}, true
}

func (s *Server) supervisorBotList(ctx context.Context, sup *botSupervisor) ([]protocol.BotSnapshot, error) {
	var result protocol.BotListResult
	if err := s.callHost(ctx, sup.conn, protocol.MethodBotList, struct{}{}, &result, 15*time.Second); err != nil {
		return nil, err
	}
	return result.Bots, nil
}

type botPublicSnapshot struct {
	ID             string                 `json:"id"`
	Name           string                 `json:"name"`
	Role           string                 `json:"role"`
	Harness        string                 `json:"harness"`
	ProviderID     string                 `json:"providerId"`
	PermissionMode string                 `json:"permissionMode"`
	Model          string                 `json:"model"`
	ManageBots     protocol.BotManageBots `json:"manageBots"`
	CreatedBy      *protocol.BotLineage   `json:"createdBy,omitempty"`
	CreatedAt      time.Time              `json:"createdAt"`
	UpdatedAt      time.Time              `json:"updatedAt"`
}

func publicBotMetadata(snapshot protocol.BotSnapshot) botPublicSnapshot {
	out := botPublicSnapshot{
		ID: snapshot.ID, Name: snapshot.Name, Role: snapshot.Role,
		Harness: snapshot.Harness, ProviderID: snapshot.ProviderID,
		PermissionMode: snapshot.PermissionMode, Model: snapshot.Model,
		ManageBots: effectiveBotManageBots(snapshot.ManageBots),
		CreatedAt:  snapshot.CreatedAt, UpdatedAt: snapshot.UpdatedAt,
	}
	if snapshot.CreatedBy != nil && snapshot.CreatedBy.HostID != "" && snapshot.CreatedBy.BotID != "" {
		lineage := *snapshot.CreatedBy
		out.CreatedBy = &lineage
	}
	return out
}

func (s *Server) recordBotAudit(
	ctx context.Context,
	auth botCLIAuth,
	action, targetHostID, targetBotID, targetGroupID string,
	detail map[string]any,
) error {
	detailJSON := "{}"
	if detail != nil {
		if raw, err := json.Marshal(detail); err == nil {
			detailJSON = string(raw)
		}
	}
	return s.store.insertBotAuditEntry(ctx, BotAuditEntry{
		ID: "baud_" + randomHex(12), ActorHostID: auth.HostID, ActorBotID: auth.BotID,
		ActorChatID: auth.ChatID, Action: action,
		TargetHostID: targetHostID, TargetBotID: targetBotID, TargetGroupID: targetGroupID,
		DetailJSON: detailJSON, CreatedAt: s.opts.Now().UTC(),
	})
}

func (s *Server) handleBotCLIMe(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	bots, err := s.supervisorBotList(r.Context(), sup)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	manage := effectiveBotManageBots(sup.self.ManageBots)
	subBots := 0
	for _, bot := range bots {
		if bot.CreatedBy != nil && bot.CreatedBy.HostID == sup.auth.HostID &&
			bot.CreatedBy.BotID == sup.auth.BotID {
			subBots++
		}
	}
	response := map[string]any{
		"hostId": sup.auth.HostID, "botId": sup.auth.BotID,
		"canManageBots": manage.Enabled,
		"quotas": map[string]any{
			"maxSubBots": manage.MaxSubBots, "maxDepth": manage.MaxDepth,
			"subBotCount": subBots, "hostMaxBots": maxBotsPerHost, "hostBotCount": len(bots),
		},
	}
	if sup.self.CreatedBy != nil && sup.self.CreatedBy.BotID != "" {
		response["createdBy"] = sup.self.CreatedBy
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleBotCLIBotsList(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	bots, err := s.supervisorBotList(r.Context(), sup)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	out := make([]botPublicSnapshot, 0, len(bots))
	for _, bot := range bots {
		out = append(out, publicBotMetadata(bot))
	}
	writeJSON(w, http.StatusOK, map[string]any{"bots": out})
}

func (s *Server) handleBotCLIBotShow(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	var bot protocol.BotSnapshot
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: r.PathValue("botId")}, &bot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": publicBotMetadata(bot)})
}

func (s *Server) handleBotCLIBotCreate(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBody+1))
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if len(data) > maxRequestBody {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "request body is too large")
		return
	}
	if strings.TrimSpace(string(data)) == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "request body is required")
		return
	}
	var rawFields map[string]json.RawMessage
	if err := json.Unmarshal(data, &rawFields); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid JSON: "+err.Error())
		return
	}
	for _, reserved := range []string{"workspacePath", "workspaceManaged", "manageBots", "createdBy", "id"} {
		if _, present := rawFields[reserved]; present {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				fmt.Sprintf("field %q is not allowed when a bot creates a bot", reserved))
			return
		}
	}
	var body struct {
		Name                 string `json:"name"`
		Role                 string `json:"role"`
		Instructions         string `json:"instructions"`
		Harness              string `json:"harness"`
		Model                string `json:"model"`
		ProviderID           string `json:"providerId"`
		PermissionMode       string `json:"permissionMode"`
		CoordinatorApprovals *bool  `json:"coordinatorApprovals"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid JSON: "+err.Error())
		return
	}
	if body.CoordinatorApprovals != nil && *body.CoordinatorApprovals {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			"coordinatorApprovals cannot be enabled by a bot")
		return
	}
	if strings.TrimSpace(body.Name) == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "name is required")
		return
	}
	bots, err := s.supervisorBotList(r.Context(), sup)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	self := sup.self
	manage := effectiveBotManageBots(self.ManageBots)
	ownerCreated := self.CreatedBy == nil ||
		(strings.TrimSpace(self.CreatedBy.HostID) == "" && strings.TrimSpace(self.CreatedBy.BotID) == "")
	if !ownerCreated {
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			"permission denied: child bots cannot create bots")
		return
	}
	depth := 0
	if !ownerCreated {
		depth = 1
	}
	if depth+1 > manage.MaxDepth {
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			fmt.Sprintf("permission denied: bot nesting depth limit reached (maxDepth %d)", manage.MaxDepth))
		return
	}
	subBots := 0
	for _, bot := range bots {
		if bot.CreatedBy != nil && bot.CreatedBy.HostID == sup.auth.HostID &&
			bot.CreatedBy.BotID == sup.auth.BotID {
			subBots++
		}
	}
	if subBots >= manage.MaxSubBots {
		writeAPIError(w, r, http.StatusConflict, protocol.ErrQuotaExceeded,
			fmt.Sprintf("sub-bot quota reached (%d of %d)", subBots, manage.MaxSubBots))
		return
	}
	if len(bots) >= maxBotsPerHost {
		writeAPIError(w, r, http.StatusConflict, protocol.ErrQuotaExceeded,
			fmt.Sprintf("host bot limit reached (%d bots)", maxBotsPerHost))
		return
	}

	actorMode := strings.TrimSpace(self.PermissionMode)
	requestedMode := strings.TrimSpace(body.PermissionMode)
	if requestedMode == "" {
		requestedMode = actorMode
	}
	rankActor, actorModeValid := permissionModeRank(actorMode)
	rankRequested, requestedModeValid := permissionModeRank(requestedMode)
	if !requestedModeValid {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			fmt.Sprintf("unknown permission mode %q", requestedMode))
		return
	}
	if !actorModeValid || rankRequested > rankActor {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			fmt.Sprintf("requested permission mode %q exceeds the supervisor's permission mode %q", requestedMode, actorMode))
		return
	}
	harness := strings.TrimSpace(body.Harness)
	if harness != "" && harness != self.Harness {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			fmt.Sprintf("requested harness %q must match the supervisor's harness %q", harness, self.Harness))
		return
	}
	harness = self.Harness
	providerID := strings.TrimSpace(body.ProviderID)
	if providerID != "" && providerID != self.ProviderID {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			"requested provider must match the supervisor's provider or be omitted")
		return
	}
	providerID = self.ProviderID
	model := strings.TrimSpace(body.Model)
	if model != "" && model != self.Model {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			fmt.Sprintf("requested model %q must match the supervisor's model %q", model, self.Model))
		return
	}
	model = self.Model
	if providerID != "" {
		cfg, err := s.providers.Get(r.Context(), providerID)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		if string(cfg.Harness) != harness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid,
				"provider harness does not match the bot harness")
			return
		}
		sup.conn.Grant(providerID)
	}
	childManage := protocol.BotManageBots{
		Enabled: false, MaxSubBots: protocol.DefaultBotMaxSubBots, MaxDepth: protocol.DefaultBotMaxDepth,
	}
	params := protocol.BotCreateParams{
		Name: strings.TrimSpace(body.Name), Role: body.Role, Instructions: body.Instructions,
		Harness: harness, ProviderID: providerID, PermissionMode: requestedMode, Model: model,
		ManageBots: &childManage,
		CreatedBy:  &protocol.BotLineage{HostID: sup.auth.HostID, BotID: sup.auth.BotID},
	}
	var created protocol.BotSnapshot
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotCreate, params, &created, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if err := s.recordBotAudit(r.Context(), sup.auth, "bot.create",
		sup.auth.HostID, created.ID, "", map[string]any{
			"name": created.Name, "harness": harness, "permissionMode": requestedMode,
			"model": model, "providerId": providerID,
		}); err != nil {
		var deleted protocol.BotDeleteResult
		_ = s.callHost(context.Background(), sup.conn, protocol.MethodBotDelete,
			protocol.BotIDParams{BotID: created.ID}, &deleted, 30*time.Second)
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": publicBotMetadata(created)})
}

func (s *Server) requireHostGroup(ctx context.Context, groupID, hostID string) (BotGroup, error) {
	group, err := s.groups.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroup{}, err
	}
	if group.HostID != hostID {
		return BotGroup{}, protocol.Errorf(protocol.ErrForbidden, "this room belongs to another host")
	}
	return group, nil
}

func (s *Server) handleBotCLIGroupsList(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	summaries, err := s.groups.listSummaries(r.Context(), sup.auth.HostID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if summaries == nil {
		summaries = []BotGroupSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": summaries})
}

func (s *Server) handleBotCLIGroupShow(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	groupID := r.PathValue("groupId")
	if _, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	snap, err := s.groups.snapshot(r.Context(), groupID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIGroupCreate(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	var body struct {
		Name         string             `json:"name"`
		MemberBotIDs []string           `json:"memberBotIds"`
		ReplyMode    *BotGroupReplyMode `json:"replyMode"`
		HostID       string             `json:"hostId"`
		Members      []struct {
			HostID string `json:"hostId"`
			BotID  string `json:"botId"`
		} `json:"members"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if host := strings.TrimSpace(body.HostID); host != "" && host != sup.auth.HostID {
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			"rooms must be created on the bot's own host")
		return
	}
	inputs := make([]groupMemberInput, 0, len(body.MemberBotIDs)+len(body.Members))
	for _, botID := range body.MemberBotIDs {
		inputs = append(inputs, groupMemberInput{HostID: sup.auth.HostID, BotID: botID})
	}
	for _, member := range body.Members {
		host := strings.TrimSpace(member.HostID)
		if host == "" {
			host = sup.auth.HostID
		}
		if host != sup.auth.HostID {
			writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
				"room members must be on the bot's own host")
			return
		}
		inputs = append(inputs, groupMemberInput{HostID: host, BotID: member.BotID})
	}
	snap, err := s.groups.createGroup(r.Context(), sup.auth.HostID, body.Name, inputs, body.ReplyMode)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	memberBotIDs := make([]string, 0, len(snap.Members))
	for _, member := range snap.Members {
		memberBotIDs = append(memberBotIDs, member.BotID)
	}
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.create",
		sup.auth.HostID, "", snap.ID, map[string]any{
			"name": snap.Name, "memberBotIds": memberBotIDs,
		}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIGroupAddMember(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	var body struct {
		HostID string `json:"hostId"`
		BotID  string `json:"botId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	hostID := strings.TrimSpace(body.HostID)
	if hostID == "" {
		hostID = sup.auth.HostID
	}
	if hostID != sup.auth.HostID {
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			"room members must be on the bot's own host")
		return
	}
	botID := strings.TrimSpace(body.BotID)
	if botID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "botId is required")
		return
	}
	groupID := r.PathValue("groupId")
	group, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	snap, err := s.groups.addMember(r.Context(), group.ID, hostID, botID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	memberID := ""
	for _, member := range snap.Members {
		if member.BotHostID == hostID && member.BotID == botID {
			memberID = member.ID
			break
		}
	}
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.add_member",
		sup.auth.HostID, "", group.ID, map[string]any{
			"memberId": memberID, "botId": botID, "hostId": hostID,
		}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIGroupRemoveMember(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	groupID := r.PathValue("groupId")
	memberID := r.PathValue("memberId")
	snap, removed, err := s.groups.removeMemberForBot(r.Context(), groupID, memberID, sup.auth.HostID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.remove_member",
		sup.auth.HostID, "", groupID, map[string]any{
			"memberId": removed.ID, "botId": removed.BotID, "hostId": removed.BotHostID,
			"name": removed.Name,
		}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIGroupPost(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	var body struct {
		Text        string   `json:"text"`
		Attachments []string `json:"attachments"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	groupID := r.PathValue("groupId")
	if _, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	snap, postID, err := s.groups.createPostAuthored(r.Context(), groupID, body.Text, body.Attachments,
		&groupPostAuthorInput{HostID: sup.auth.HostID, BotID: sup.auth.BotID, Name: sup.self.Name})
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.post",
		sup.auth.HostID, "", groupID, map[string]any{"postId": postID}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIGroupUpdate(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	var body struct {
		Name             *string            `json:"name"`
		ReplyMode        *BotGroupReplyMode `json:"replyMode"`
		ExpectedRevision *int               `json:"expectedRevision"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	groupID := r.PathValue("groupId")
	if _, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	snap, err := s.groups.updateGroup(r.Context(), groupID, body.Name, body.ReplyMode, body.ExpectedRevision)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	detail := map[string]any{}
	changed := make([]string, 0, 2)
	if body.Name != nil {
		changed = append(changed, "name")
		detail["name"] = snap.Name
	}
	if body.ReplyMode != nil {
		changed = append(changed, "replyMode")
		detail["replyMode"] = snap.ReplyMode
	}
	if body.ExpectedRevision != nil {
		detail["expectedRevision"] = *body.ExpectedRevision
	}
	detail["fields"] = changed
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.update",
		sup.auth.HostID, "", groupID, detail); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIBotUpdate(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	rawFields, err := readBotCLIJSONObject(r)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if len(rawFields) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			"at least one of name, role, instructions, or model is required")
		return
	}
	for _, key := range sortedRawFieldKeys(rawFields) {
		if botUpdateOneWayDoorFields[key] {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				fmt.Sprintf("field %q is not supported in stage 2A (one-way door, reserved for 2B)", key))
			return
		}
		if key == "manageBots" {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				`field "manageBots" is not allowed: only the owner can change bot capabilities`)
			return
		}
		if !botUpdateAllowedFields[key] {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				fmt.Sprintf("field %q is not supported in stage 2A", key))
			return
		}
	}
	var (
		name, role, instructions, model *string
	)
	for _, key := range sortedRawFieldKeys(rawFields) {
		value, err := decodeBotCLIStringField(rawFields[key], key)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		copied := value
		switch key {
		case "name":
			name = &copied
		case "role":
			role = &copied
		case "instructions":
			instructions = &copied
		case "model":
			model = &copied
		}
	}
	if model != nil {
		requested := strings.TrimSpace(*model)
		operatorModel := strings.TrimSpace(sup.self.Model)
		if requested != operatorModel {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				"model cannot exceed the operator's model; stage 2A only allows your own model")
			return
		}
		*model = requested
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "botId is required")
		return
	}
	params := protocol.BotUpdateParams{
		BotID: botID, Name: name, Role: role, Instructions: instructions, Model: model,
	}
	var updated protocol.BotSnapshot
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotUpdate, params, &updated, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if s.groups != nil {
		s.groups.syncBotProfile(r.Context(), sup.auth.HostID, updated)
	}
	detail := map[string]any{}
	changed := make([]string, 0, 4)
	if name != nil {
		changed = append(changed, "name")
		detail["name"] = updated.Name
	}
	if role != nil {
		changed = append(changed, "role")
		detail["role"] = updated.Role
	}
	if instructions != nil {
		changed = append(changed, "instructions")
		// Record only the length; instruction text stays out of the audit log.
		detail["instructionsLength"] = utf8.RuneCountInString(*instructions)
	}
	if model != nil {
		changed = append(changed, "model")
		detail["model"] = updated.Model
	}
	detail["fields"] = changed
	if err := s.recordBotAudit(r.Context(), sup.auth, "bot.update",
		sup.auth.HostID, botID, "", detail); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": publicBotMetadata(updated)})
}

func (s *Server) handleBotCLIGroupAttachmentUpload(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	groupID := r.PathValue("groupId")
	if _, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, protocol.MaxChatAttachmentBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrInvalidRequest, "attachment is too large")
		return
	}
	upload, err := s.groups.uploadGroupAttachment(r.Context(), groupID,
		r.URL.Query().Get("name"), r.Header.Get("Content-Type"), body)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	// Staged attachments carry no author column; the bot author is recorded on
	// the post that sends them.
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.attachment_upload",
		sup.auth.HostID, "", groupID, map[string]any{
			"attachmentId": upload.AttachmentID, "name": upload.Name,
			"mime": upload.Mime, "size": upload.Size,
		}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"attachment": upload})
}

func rejectBotCLITurnBody(r *http.Request) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBody+1))
	if err != nil {
		return protocol.Errorf(protocol.ErrInvalidRequest, "invalid request body")
	}
	if len(data) > maxRequestBody {
		return protocol.Errorf(protocol.ErrInvalidRequest, "request body is too large")
	}
	if strings.TrimSpace(string(data)) == "" {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return protocol.Errorf(protocol.ErrInvalidRequest, "invalid JSON: "+err.Error())
	}
	if _, present := fields["text"]; present {
		return protocol.Errorf(protocol.ErrInvalidRequest, "text is not supported in stage 2A (reserved for 2B)")
	}
	return protocol.Errorf(protocol.ErrInvalidRequest, "request body is not supported")
}

func (s *Server) handleBotCLIGroupTurnRetry(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIGroupTurn(w, r, "retry")
}

func (s *Server) handleBotCLIGroupTurnSteer(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIGroupTurn(w, r, "steer")
}

func (s *Server) handleBotCLIGroupTurnSendNow(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIGroupTurn(w, r, "send-now")
}

func (s *Server) handleBotCLIGroupTurn(w http.ResponseWriter, r *http.Request, operation string) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	if err := rejectBotCLITurnBody(r); err != nil {
		writeMappedError(w, r, err)
		return
	}
	groupID := r.PathValue("groupId")
	if _, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	turnID := strings.TrimSpace(r.PathValue("turnId"))
	var (
		snap   BotGroupSnapshot
		err    error
		action string
	)
	switch operation {
	case "retry":
		snap, err = s.groups.retryGroupTurn(r.Context(), groupID, turnID)
		action = "group.turn_retry"
	case "steer":
		snap, err = s.groups.steerGroupTurn(r.Context(), groupID, turnID)
		action = "group.turn_steer"
	case "send-now":
		snap, err = s.groups.sendGroupTurnNow(r.Context(), groupID, turnID)
		action = "group.turn_send_now"
	}
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if err := s.recordBotAudit(r.Context(), sup.auth, action,
		sup.auth.HostID, "", groupID, map[string]any{"turnId": turnID}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleBotCLIGroupRespond(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	rawFields, err := readBotCLIJSONObject(r)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	for _, key := range sortedRawFieldKeys(rawFields) {
		if key == "answer" {
			continue
		}
		if key == "decision" {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				"approve/deny is not supported in stage 2A (reserved for 2B)")
			return
		}
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			fmt.Sprintf("field %q is not supported; send only an answer", key))
		return
	}
	rawAnswer, present := rawFields["answer"]
	if !present {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "an answer is required")
		return
	}
	answer, err := decodeBotCLIStringField(rawAnswer, "answer")
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	answer = strings.TrimSpace(answer)
	if answer == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "an answer is required")
		return
	}
	groupID := r.PathValue("groupId")
	group, err := s.requireHostGroup(r.Context(), groupID, sup.auth.HostID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	requestID := strings.TrimSpace(r.PathValue("requestId"))
	snap, err := s.groups.snapshot(r.Context(), group.ID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	kind := ""
	for _, pending := range snap.PendingRequests {
		if pending.Request != nil && pending.Request.RequestID == requestID {
			kind = pending.Request.Kind
			break
		}
	}
	switch kind {
	case "question":
	case "permission":
		writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
			"approve/deny is not supported in stage 2A (reserved for 2B)")
		return
	default:
		writeAPIError(w, r, http.StatusConflict, protocol.ErrChatRequestResolved,
			"this request was already answered")
		return
	}
	actor := nonEmpty(strings.TrimSpace(sup.self.Name), sup.auth.BotID)
	updated, err := s.groups.respondGroupRequest(r.Context(), group.ID, requestID,
		groupRespondInput{Answers: []string{answer}}, actor)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	// The answer text is not logged; only its id, kind, and length are recorded.
	if err := s.recordBotAudit(r.Context(), sup.auth, "group.respond",
		sup.auth.HostID, "", group.ID, map[string]any{
			"requestId": requestID, "kind": kind, "answerLength": utf8.RuneCountInString(answer),
		}); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": updated})
}

func (s *Server) handleBotCLIBotChats(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	if botID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "botId is required")
		return
	}
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: botID}, &protocol.BotSnapshot{}, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.BotChatsResult
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotChats,
		protocol.BotIDParams{BotID: botID}, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if result.Sessions == nil {
		result.Sessions = []protocol.SessionSnapshot{}
	}
	writeJSON(w, http.StatusOK, result)
}

type botChatReadStreaming struct {
	TurnID string `json:"turnId,omitempty"`
	Text   string `json:"text"`
}

type botChatReadMessage struct {
	Ordinal   int64     `json:"ordinal"`
	TurnID    string    `json:"turnId,omitempty"`
	Role      string    `json:"role"`
	Kind      string    `json:"kind"`
	Text      string    `json:"text,omitempty"`
	Tool      string    `json:"tool,omitempty"`
	Status    string    `json:"status,omitempty"`
	CreatedAt time.Time `json:"createdAt,omitempty"`
}

type botChatReadSnapshot struct {
	ChatID    string                `json:"chatId"`
	BotID     string                `json:"botId"`
	Title     string                `json:"title,omitempty"`
	Limit     int                   `json:"limit"`
	Messages  []botChatReadMessage  `json:"messages"`
	Streaming *botChatReadStreaming `json:"streaming,omitempty"`
	HasMore   bool                  `json:"hasMore"`
}

// projectBotChatItem whitelists the chat fields a bot reader may see:
// completed message text, reasoning text, and tool names. Raw payloads,
// commands, outputs, requests, and logs are never returned.
func projectBotChatItem(item protocol.ChatItemSnapshot) (botChatReadMessage, bool) {
	if item.AgentID != "" {
		return botChatReadMessage{}, false
	}
	message := botChatReadMessage{Ordinal: item.Ordinal, TurnID: item.TurnID, CreatedAt: item.CreatedAt}
	switch item.Kind {
	case "message.completed":
		var payload struct {
			Text string `json:"text"`
		}
		if json.Unmarshal(item.Payload, &payload) != nil {
			return botChatReadMessage{}, false
		}
		text := strings.TrimSpace(payload.Text)
		if text == "" {
			return botChatReadMessage{}, false
		}
		message.Role, message.Kind, message.Text = "assistant", "message", text
	case "reasoning.completed":
		var payload struct {
			Text string `json:"text"`
		}
		if json.Unmarshal(item.Payload, &payload) != nil {
			return botChatReadMessage{}, false
		}
		text := strings.TrimSpace(payload.Text)
		if text == "" {
			return botChatReadMessage{}, false
		}
		message.Role, message.Kind, message.Text = "assistant", "reasoning", text
	case "tool.started", "tool.updated", "tool.completed":
		var payload struct {
			Name   string `json:"name"`
			Status string `json:"status"`
		}
		if json.Unmarshal(item.Payload, &payload) != nil {
			return botChatReadMessage{}, false
		}
		name := strings.TrimSpace(payload.Name)
		if name == "" {
			return botChatReadMessage{}, false
		}
		message.Role, message.Kind, message.Tool = "assistant", "tool", name
		switch item.Kind {
		case "tool.started":
			message.Status = "running"
		case "tool.completed":
			message.Status = "completed"
		case "tool.updated":
			message.Status = strings.TrimSpace(payload.Status)
		}
	default:
		return botChatReadMessage{}, false
	}
	if message.CreatedAt.IsZero() {
		message.CreatedAt = item.UpdatedAt
	}
	return message, true
}

func projectBotChatHistory(
	botID, chatID, title string, limit int, history protocol.SessionChatHistoryResult,
) botChatReadSnapshot {
	out := botChatReadSnapshot{
		ChatID: chatID, BotID: botID, Title: title, Limit: limit,
		Messages: make([]botChatReadMessage, 0, len(history.Items)+len(history.Turns)),
	}
	itemsByTurn := make(map[string][]protocol.ChatItemSnapshot)
	knownTurns := make(map[string]bool, len(history.Turns))
	for _, item := range history.Items {
		itemsByTurn[item.TurnID] = append(itemsByTurn[item.TurnID], item)
	}
	appendItems := func(items []protocol.ChatItemSnapshot) {
		sort.SliceStable(items, func(i, j int) bool { return items[i].Ordinal < items[j].Ordinal })
		for _, item := range items {
			if message, ok := projectBotChatItem(item); ok {
				out.Messages = append(out.Messages, message)
			}
		}
	}
	for _, turn := range history.Turns {
		knownTurns[turn.TurnID] = true
		if prompt := strings.TrimSpace(turn.Prompt); prompt != "" {
			out.Messages = append(out.Messages, botChatReadMessage{
				TurnID: turn.TurnID, Role: "user", Kind: "prompt",
				Text: prompt, CreatedAt: turn.StartedAt,
			})
		}
		appendItems(itemsByTurn[turn.TurnID])
	}
	orphans := make([]protocol.ChatItemSnapshot, 0)
	for _, item := range history.Items {
		if item.TurnID == "" || !knownTurns[item.TurnID] {
			orphans = append(orphans, item)
		}
	}
	appendItems(orphans)
	if len(out.Messages) > limit {
		out.Messages = out.Messages[len(out.Messages)-limit:]
		out.HasMore = true
	}
	out.HasMore = out.HasMore || history.HasMore
	if history.Streaming != nil && strings.TrimSpace(history.Streaming.Text) != "" {
		out.Streaming = &botChatReadStreaming{
			TurnID: history.Streaming.TurnID, Text: history.Streaming.Text,
		}
	}
	return out
}

func (s *Server) handleBotCLIBotChatRead(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	botID := strings.TrimSpace(r.PathValue("botId"))
	chatID := strings.TrimSpace(r.PathValue("chatId"))
	if botID == "" || chatID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "botId and chatId are required")
		return
	}
	limit := botChatReadDefaultLimit
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				"limit must be a positive integer")
			return
		}
		limit = parsed
	}
	if limit > botChatReadMaxLimit {
		limit = botChatReadMaxLimit
	}
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: botID}, &protocol.BotSnapshot{}, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	var chats protocol.BotChatsResult
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodBotChats,
		protocol.BotIDParams{BotID: botID}, &chats, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	var chat *protocol.SessionSnapshot
	for index := range chats.Sessions {
		if chats.Sessions[index].ID == chatID {
			chat = &chats.Sessions[index]
			break
		}
	}
	if chat == nil {
		writeAPIError(w, r, http.StatusNotFound, protocol.ErrSessionNotFound,
			"chat does not belong to this bot on this host")
		return
	}
	var history protocol.SessionChatHistoryResult
	if err := s.callHost(r.Context(), sup.conn, protocol.MethodSessionChatHistory,
		protocol.SessionChatHistoryParams{SessionID: chatID, Limit: limit}, &history, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, projectBotChatHistory(botID, chatID, chat.Title, limit, history))
}

type botAuditEntrySnapshot struct {
	ID            string          `json:"id"`
	ActorHostID   string          `json:"actorHostId"`
	ActorBotID    string          `json:"actorBotId"`
	ActorChatID   string          `json:"actorChatId"`
	Action        string          `json:"action"`
	TargetHostID  string          `json:"targetHostId"`
	TargetBotID   string          `json:"targetBotId"`
	TargetGroupID string          `json:"targetGroupId"`
	Detail        json.RawMessage `json:"detail"`
	CreatedAt     time.Time       `json:"createdAt"`
}

func (s *Server) handleBotAudit(w http.ResponseWriter, r *http.Request) {
	hostID := r.PathValue("hostId")
	botID := r.PathValue("botId")
	if _, err := s.hosts.Get(r.Context(), hostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				"limit must be a positive integer")
			return
		}
		limit = parsed
	}
	if limit > 200 {
		limit = 200
	}
	entries, err := s.store.listBotAuditEntries(r.Context(), hostID, botID, limit)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	out := make([]botAuditEntrySnapshot, 0, len(entries))
	for _, entry := range entries {
		detail := json.RawMessage(entry.DetailJSON)
		if len(detail) == 0 || !json.Valid(detail) {
			detail = json.RawMessage(`{}`)
		}
		out = append(out, botAuditEntrySnapshot{
			ID: entry.ID, ActorHostID: entry.ActorHostID, ActorBotID: entry.ActorBotID,
			ActorChatID: entry.ActorChatID, Action: entry.Action,
			TargetHostID: entry.TargetHostID, TargetBotID: entry.TargetBotID,
			TargetGroupID: entry.TargetGroupID, Detail: detail, CreatedAt: entry.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": out})
}
