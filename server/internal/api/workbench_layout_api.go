package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const workbenchLayoutMaxBatch = 200

type workbenchLayoutOpsRequest struct {
	BaseRevision *int64              `json:"baseRevision"`
	OpID         string              `json:"opId,omitempty"`
	Op           *workbenchLayoutOp  `json:"op,omitempty"`
	Ops          []workbenchLayoutOp `json:"ops,omitempty"`
}

type workbenchLayoutSeedRequest struct {
	BaseRevision *int64          `json:"baseRevision"`
	Layout       json.RawMessage `json:"layout"`
}

func writeWorkbenchLayoutConflict(w http.ResponseWriter, r *http.Request, record WorkbenchLayoutRecord) {
	writeJSON(w, http.StatusConflict, map[string]any{
		"error": map[string]any{
			"code":    "layout_conflict",
			"message": "the sidebar layout changed since it was loaded",
			"details": map[string]any{
				"layout": record.Layout, "revision": record.Revision,
			},
		},
		"layout":   record.Layout,
		"revision": record.Revision,
	})
}

func decodeWorkbenchLayoutOpsRequest(r *http.Request) (workbenchLayoutOpsRequest, []workbenchLayoutOp, error) {
	var body workbenchLayoutOpsRequest
	if err := decodeJSON(r, &body); err != nil {
		return body, nil, err
	}
	var ops []workbenchLayoutOp
	switch {
	case body.Op != nil && len(body.Ops) > 0:
		return body, nil, fmt.Errorf("use either op or ops, not both")
	case body.Op != nil:
		op := *body.Op
		if op.OpID == "" {
			op.OpID = strings.TrimSpace(body.OpID)
		}
		ops = []workbenchLayoutOp{op}
	case len(body.Ops) > 0:
		ops = append(ops, body.Ops...)
		if trimmed := strings.TrimSpace(body.OpID); trimmed != "" && ops[0].OpID == "" {
			ops[0].OpID = trimmed
		}
	default:
		return body, nil, fmt.Errorf("op or ops is required")
	}
	if len(ops) > workbenchLayoutMaxBatch {
		return body, nil, fmt.Errorf("too many layout ops (max %d)", workbenchLayoutMaxBatch)
	}
	if body.BaseRevision == nil {
		return body, nil, fmt.Errorf("baseRevision is required")
	}
	return body, ops, nil
}

func newWorkbenchFolderID() string {
	return "fld_" + randomHex(5)
}

func workbenchLayoutOpAuditEntry(
	auth botCLIAuth, outcome workbenchLayoutOpOutcome, op workbenchLayoutOp, now time.Time,
) BotAuditEntry {
	targetHostID, targetBotID, targetGroupID := layoutAuditTargets(op.Key)
	detail := make(map[string]any, len(outcome.Detail)+2)
	for key, value := range outcome.Detail {
		detail[key] = value
	}
	if op.OpID != "" {
		detail["opId"] = op.OpID
	}
	detail["changed"] = outcome.Changed
	detailJSON := "{}"
	if raw, err := json.Marshal(detail); err == nil {
		detailJSON = string(raw)
	}
	return BotAuditEntry{
		ID: "baud_" + randomHex(12), ActorHostID: auth.HostID, ActorBotID: auth.BotID,
		ActorChatID: auth.ChatID, Action: outcome.Action,
		TargetHostID: targetHostID, TargetBotID: targetBotID, TargetGroupID: targetGroupID,
		DetailJSON: detailJSON, CreatedAt: now.UTC(),
	}
}

func layoutAuditTargets(key string) (hostID, botID, groupID string) {
	key = strings.TrimSpace(key)
	if key == "" {
		return "", "", ""
	}
	if strings.HasPrefix(key, "group:") {
		parts := strings.Split(key, ":")
		if len(parts) == 3 {
			return parts[1], "", parts[2]
		}
		return "", "", ""
	}
	if host, bot, ok := strings.Cut(key, ":"); ok {
		return host, bot, ""
	}
	return "", "", ""
}

func writeWorkbenchLayoutRecord(w http.ResponseWriter, record WorkbenchLayoutRecord) {
	writeJSON(w, http.StatusOK, map[string]any{
		"layout": record.Layout, "revision": record.Revision,
	})
}

func layoutOpFailure(w http.ResponseWriter, r *http.Request, err error) {
	var conflict *workbenchLayoutConflictError
	if errors.As(err, &conflict) {
		writeWorkbenchLayoutConflict(w, r, conflict.Current)
		return
	}
	var validation *workbenchLayoutValidationError
	if errors.As(err, &validation) {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, validation.Error())
		return
	}
	writeMappedError(w, r, err)
}

func (s *Server) handleWorkbenchLayoutGet(w http.ResponseWriter, r *http.Request) {
	record, _, err := s.store.getWorkbenchLayout(r.Context(), workbenchLayoutOwnerID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeWorkbenchLayoutRecord(w, record)
}

func (s *Server) handleWorkbenchLayoutOps(w http.ResponseWriter, r *http.Request) {
	body, ops, err := decodeWorkbenchLayoutOpsRequest(r)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	record, outcomes, err := s.store.applyWorkbenchLayoutOps(r.Context(), workbenchLayoutOwnerID,
		*body.BaseRevision, ops, newWorkbenchFolderID, s.opts.Now(), nil)
	if err != nil {
		layoutOpFailure(w, r, err)
		return
	}
	for _, outcome := range outcomes {
		if outcome.Outcome.Changed {
			if s.groups != nil {
				s.groups.hub.markLayout(record.Revision)
			}
			break
		}
	}
	identity, _ := identityFrom(r.Context())
	s.logger.Info("workbench layout updated",
		"actor", identity.User.Username, "revision", record.Revision, "ops", len(outcomes))
	writeWorkbenchLayoutRecord(w, record)
}

func (s *Server) handleWorkbenchLayoutSeed(w http.ResponseWriter, r *http.Request) {
	var body workbenchLayoutSeedRequest
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if len(body.Layout) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "layout is required")
		return
	}
	layout, err := parseWorkbenchLayout(body.Layout)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	record, changed, err := s.store.seedWorkbenchLayout(r.Context(), workbenchLayoutOwnerID,
		body.BaseRevision, layout, s.opts.Now())
	if err != nil {
		layoutOpFailure(w, r, err)
		return
	}
	if changed && s.groups != nil {
		s.groups.hub.markLayout(record.Revision)
	}
	identity, _ := identityFrom(r.Context())
	s.logger.Info("workbench layout seeded",
		"actor", identity.User.Username, "revision", record.Revision)
	writeWorkbenchLayoutRecord(w, record)
}

// ----------------------------------------------------------- resolved bot view

type workbenchLayoutResolvedItem struct {
	Key        string `json:"key"`
	Kind       string `json:"kind"`
	Name       string `json:"name,omitempty"`
	HostID     string `json:"hostId,omitempty"`
	HostName   string `json:"hostName,omitempty"`
	HostOnline bool   `json:"hostOnline"`
	BotID      string `json:"botId,omitempty"`
	GroupID    string `json:"groupId,omitempty"`
	Missing    bool   `json:"missing,omitempty"`
}

type workbenchLayoutView struct {
	Layout        WorkbenchLayout               `json:"layout"`
	Revision      int64                         `json:"revision"`
	UpdatedAt     *time.Time                    `json:"updatedAt,omitempty"`
	Items         []workbenchLayoutResolvedItem `json:"items"`
	Unplaced      []string                      `json:"unplaced"`
	EffectiveRoot []string                      `json:"effectiveRoot"`
}

func (s *Server) resolveWorkbenchLayoutView(ctx context.Context, record WorkbenchLayoutRecord) workbenchLayoutView {
	view := workbenchLayoutView{
		Layout: record.Layout, Revision: record.Revision,
		Items: []workbenchLayoutResolvedItem{}, Unplaced: []string{},
		EffectiveRoot: []string{},
	}
	if !record.UpdatedAt.IsZero() {
		updated := record.UpdatedAt
		view.UpdatedAt = &updated
	}
	hosts, err := s.hosts.List(ctx)
	if err != nil {
		hosts = []HostInfo{}
	}
	hostByID := make(map[string]HostInfo, len(hosts))
	for _, host := range hosts {
		hostByID[host.ID] = host
	}
	itemsByKey := make(map[string]workbenchLayoutResolvedItem)
	orderedBots := make([]string, 0)
	orderedGroups := make([]string, 0)

	for _, host := range hosts {
		if !host.Online {
			continue
		}
		conn, ok := s.hosts.Connection(host.ID)
		if !ok {
			continue
		}
		var result protocol.BotListResult
		if err := s.callHost(ctx, conn, protocol.MethodBotList, struct{}{}, &result, 8*time.Second); err != nil {
			continue
		}
		for _, bot := range result.Bots {
			key := host.ID + ":" + bot.ID
			if _, seen := itemsByKey[key]; seen {
				continue
			}
			orderedBots = append(orderedBots, key)
			itemsByKey[key] = workbenchLayoutResolvedItem{
				Key: key, Kind: "bot", Name: bot.Name,
				HostID: host.ID, HostName: host.Name, HostOnline: host.Online, BotID: bot.ID,
			}
		}
	}
	for _, host := range hosts {
		groups, err := s.store.listBotGroupsByHost(ctx, host.ID)
		if err != nil {
			continue
		}
		for _, group := range groups {
			key := "group:" + host.ID + ":" + group.ID
			if _, seen := itemsByKey[key]; seen {
				continue
			}
			orderedGroups = append(orderedGroups, key)
			itemsByKey[key] = workbenchLayoutResolvedItem{
				Key: key, Kind: "group", Name: group.Name,
				HostID: host.ID, HostName: host.Name, HostOnline: host.Online, GroupID: group.ID,
			}
		}
	}

	orderedKnown := make([]string, 0, len(orderedBots)+len(orderedGroups))
	orderedKnown = append(orderedKnown, orderedBots...)
	orderedKnown = append(orderedKnown, orderedGroups...)

	placed := make(map[string]bool)
	for _, entry := range record.Layout.Root {
		if !isFolderSlot(entry) {
			placed[entry] = true
		}
	}
	for _, folder := range record.Layout.Folders {
		for _, key := range folder.Keys {
			placed[key] = true
		}
	}
	unplaced := make([]string, 0)
	for _, key := range orderedKnown {
		if !placed[key] {
			unplaced = append(unplaced, key)
		}
	}
	effectiveRoot := make([]string, 0, len(record.Layout.Root)+len(unplaced))
	effectiveRoot = append(effectiveRoot, record.Layout.Root...)
	effectiveRoot = append(effectiveRoot, unplaced...)

	view.Items = make([]workbenchLayoutResolvedItem, 0, len(itemsByKey)+4)
	seenItems := make(map[string]bool, len(itemsByKey))
	for _, key := range orderedKnown {
		item, ok := itemsByKey[key]
		if !ok || seenItems[key] {
			continue
		}
		seenItems[key] = true
		view.Items = append(view.Items, item)
	}
	for _, key := range layoutKeysInOrder(record.Layout) {
		if seenItems[key] {
			continue
		}
		seenItems[key] = true
		view.Items = append(view.Items, resolveUnknownLayoutKey(key, hostByID))
	}
	view.Unplaced = unplaced
	view.EffectiveRoot = effectiveRoot
	return view
}

func layoutKeysInOrder(layout WorkbenchLayout) []string {
	seen := make(map[string]bool)
	out := make([]string, 0)
	add := func(key string) {
		if key == "" || isFolderSlot(key) || seen[key] {
			return
		}
		seen[key] = true
		out = append(out, key)
	}
	for _, folder := range layout.Folders {
		for _, key := range folder.Keys {
			add(key)
		}
	}
	for _, entry := range layout.Root {
		if !isFolderSlot(entry) {
			add(entry)
		}
	}
	return out
}

func resolveUnknownLayoutKey(key string, hosts map[string]HostInfo) workbenchLayoutResolvedItem {
	item := workbenchLayoutResolvedItem{Key: key, Missing: true}
	if strings.HasPrefix(key, "group:") {
		parts := strings.Split(key, ":")
		if len(parts) == 3 {
			item.Kind = "group"
			item.HostID = parts[1]
			item.GroupID = parts[2]
		} else {
			item.Kind = "unknown"
		}
	} else if hostID, botID, ok := strings.Cut(key, ":"); ok && hostID != "" && botID != "" {
		item.Kind = "bot"
		item.HostID = hostID
		item.BotID = botID
	} else {
		item.Kind = "unknown"
	}
	if host, ok := hosts[item.HostID]; ok {
		item.HostName = host.Name
		item.HostOnline = host.Online
	}
	return item
}

func (s *Server) handleBotCLIWorkbenchLayoutShow(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.resolveBotSupervisor(w, r); !ok {
		return
	}
	record, _, err := s.store.getWorkbenchLayout(r.Context(), workbenchLayoutOwnerID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, s.resolveWorkbenchLayoutView(r.Context(), record))
}

func (s *Server) handleBotCLIWorkbenchLayoutOps(w http.ResponseWriter, r *http.Request) {
	sup, ok := s.resolveBotSupervisor(w, r)
	if !ok {
		return
	}
	body, ops, err := decodeWorkbenchLayoutOpsRequest(r)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	now := s.opts.Now().UTC()
	hook := func(tx *sql.Tx, outcomes []appliedWorkbenchLayoutOp) error {
		for _, outcome := range outcomes {
			entry := workbenchLayoutOpAuditEntry(sup.auth, outcome.Outcome, outcome.Op, now)
			if err := insertBotAuditEntryTx(r.Context(), tx, entry); err != nil {
				return err
			}
		}
		return nil
	}
	record, outcomes, err := s.store.applyWorkbenchLayoutOps(r.Context(), workbenchLayoutOwnerID,
		*body.BaseRevision, ops, newWorkbenchFolderID, now, hook)
	if err != nil {
		layoutOpFailure(w, r, err)
		return
	}
	for _, outcome := range outcomes {
		if outcome.Outcome.Changed {
			if s.groups != nil {
				s.groups.hub.markLayout(record.Revision)
			}
			break
		}
	}
	writeJSON(w, http.StatusOK, s.resolveWorkbenchLayoutView(r.Context(), record))
}
