package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type fakeGroupFile struct {
	data string
}

type fakeGroupAttachment struct {
	ID   string
	Name string
	Mime string
	Size int64
	Path string
	Data []byte
}

type fakeGroupSession struct {
	ID             string
	BotID          string
	GroupID        string
	Title          string
	State          string
	Activity       string
	TurnID         string
	TurnState      string
	Prompt         string
	StreamingText  string
	Reply          string
	TurnError      string
	Origin         string
	OriginRef      string
	Items          []protocol.ChatItemSnapshot
	Requests       []protocol.ChatRequestSnapshot
	CancelCalls    []string
	SteerCalls     []protocol.SessionSteerParams
	PermissionResp []protocol.SessionRespondPermissionParams
	QuestionResp   []protocol.SessionRespondQuestionParams
}

type fakeGroupHost struct {
	mu              sync.Mutex
	hostID          string
	hostName        string
	bots            map[string]protocol.BotSnapshot
	workspaces      map[string]protocol.GroupWorkspaceSnapshot
	sessions        map[string]*fakeGroupSession
	seatIndex       map[string]string
	botChatSessions map[string][]protocol.SessionSnapshot

	wakeParams            []protocol.BotWakeParams
	workspaceCreateCalls  []protocol.GroupWorkspaceCreateParams
	workspaceDeleteCalls  []string
	closeCalls            []protocol.GroupMemberCloseParams
	events                []string
	turnFilesCalls        []protocol.GroupMemberTurnFilesParams
	deleteWorkspaceErr    error
	closeErr              error
	busyReasons           map[string]string
	turnFiles             map[string][]protocol.GroupTurnFile
	groupFiles            map[string]map[string]fakeGroupFile
	groupListings         map[string]map[string][]protocol.FileEntry
	botListings           map[string]map[string][]protocol.FileEntry
	botContents           map[string]map[string]string
	attachments           map[string]map[string]fakeGroupAttachment
	uploadCalls           []protocol.GroupAttachmentUploadParams
	deleteAttachmentCalls []protocol.GroupAttachmentDeleteParams
	groupPreviewCalls     []protocol.GroupFilePreviewParams
	stageFileCalls        []protocol.SessionStageFileParams
	uploadErr             error
	uploadResultOverride  *protocol.GroupAttachmentUploadResult
	deleteAttachmentErr   error
	groupPreviewErr       error
	stageFileErr          error
	turnSeq               int
	seatSeq               int
	stageSeq              int
}

func newFakeGroupHost(hostID, name string, bots ...protocol.BotSnapshot) *fakeGroupHost {
	h := &fakeGroupHost{
		hostID: hostID, hostName: name,
		bots:            make(map[string]protocol.BotSnapshot),
		workspaces:      make(map[string]protocol.GroupWorkspaceSnapshot),
		sessions:        make(map[string]*fakeGroupSession),
		seatIndex:       make(map[string]string),
		botChatSessions: make(map[string][]protocol.SessionSnapshot),
		busyReasons:     make(map[string]string),
		turnFiles:       make(map[string][]protocol.GroupTurnFile),
		groupFiles:      make(map[string]map[string]fakeGroupFile),
		groupListings:   make(map[string]map[string][]protocol.FileEntry),
		botListings:     make(map[string]map[string][]protocol.FileEntry),
		botContents:     make(map[string]map[string]string),
		attachments:     make(map[string]map[string]fakeGroupAttachment),
	}
	for _, bot := range bots {
		h.bots[bot.ID] = bot
	}
	return h
}

func testGroupBot(id, name, role string) protocol.BotSnapshot {
	return protocol.BotSnapshot{
		ID: id, Name: name, Role: role, AvatarShape: "orb", AvatarColor: "ink",
		Harness: "claude", PermissionMode: "ask", WorkspacePath: "/data/bots/" + id,
	}
}

func (h *fakeGroupHost) snapshotLocked(sess *fakeGroupSession) protocol.SessionSnapshot {
	return protocol.SessionSnapshot{
		ID: sess.ID, BotID: sess.BotID, GroupID: sess.GroupID, Title: sess.Title,
		Kind: "chat", Harness: "claude", State: sess.State,
		Activity: protocol.ActivitySummary{State: sess.Activity},
	}
}

func (h *fakeGroupHost) sessionSnapshot(sessionID string) (protocol.SessionSnapshot, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	sess, ok := h.sessions[sessionID]
	if !ok {
		return protocol.SessionSnapshot{}, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
	}
	return h.snapshotLocked(sess), nil
}

func (h *fakeGroupHost) seatSession(groupID, botID string) *fakeGroupSession {
	h.mu.Lock()
	defer h.mu.Unlock()
	id := h.seatIndex[groupID+"\x00"+botID]
	if id == "" {
		return nil
	}
	return h.sessions[id]
}

func (h *fakeGroupHost) setSeatItems(sessionID string, items ...protocol.ChatItemSnapshot) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if sess, ok := h.sessions[sessionID]; ok {
		sess.Items = append([]protocol.ChatItemSnapshot(nil), items...)
	}
}

func (h *fakeGroupHost) seatSessionByID(sessionID string) *fakeGroupSession {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.sessions[sessionID]
}

func (h *fakeGroupHost) seatState(sessionID string) (state, reply string, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	sess, found := h.sessions[sessionID]
	if !found {
		return "", "", false
	}
	return sess.State, sess.Reply, true
}

func (h *fakeGroupHost) completeSeat(sessionID, reply string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if sess, ok := h.sessions[sessionID]; ok {
		sess.TurnState = "completed"
		sess.StreamingText = ""
		sess.Reply = reply
		sess.TurnError = ""
		sess.Activity = "idle"
		sess.Requests = nil
	}
}

func (h *fakeGroupHost) failSeat(sessionID, message string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if sess, ok := h.sessions[sessionID]; ok {
		sess.TurnState = "failed"
		sess.TurnError = message
		sess.Activity = "idle"
		sess.Requests = nil
	}
}

func (h *fakeGroupHost) setSeatRequest(sessionID, requestID, kind string, payload any) {
	h.mu.Lock()
	defer h.mu.Unlock()
	sess, ok := h.sessions[sessionID]
	if !ok {
		return
	}
	raw, _ := json.Marshal(payload)
	sess.TurnState = "waiting_input"
	sess.Activity = "waiting"
	sess.Requests = []protocol.ChatRequestSnapshot{{
		RequestID: requestID, TurnID: sess.TurnID, Kind: kind, State: "pending", Payload: raw,
	}}
}

func (h *fakeGroupHost) resolveSeatRequestExternally(sessionID, requestID string, response map[string]any) {
	h.mu.Lock()
	defer h.mu.Unlock()
	sess, ok := h.sessions[sessionID]
	if !ok {
		return
	}
	for index := range sess.Requests {
		if sess.Requests[index].RequestID != requestID || sess.Requests[index].State != "pending" {
			continue
		}
		raw, _ := json.Marshal(response)
		sess.Requests[index].State = "answered"
		sess.Requests[index].Response = raw
		sess.TurnState = "streaming"
		sess.Activity = "working"
		return
	}
}

func (h *fakeGroupHost) setStreamingText(sessionID, text string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if sess, ok := h.sessions[sessionID]; ok {
		sess.StreamingText = text
	}
}

func (h *fakeGroupHost) setTurnFiles(sessionID, turnID string, files ...protocol.GroupTurnFile) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.turnFiles[sessionID+"\x00"+turnID] = files
}

func (h *fakeGroupHost) removeSeatSession(sessionID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if sess, ok := h.sessions[sessionID]; ok {
		delete(h.seatIndex, sess.GroupID+"\x00"+sess.BotID)
		delete(h.sessions, sessionID)
	}
}

func (h *fakeGroupHost) wakeCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.wakeParams)
}

func (h *fakeGroupHost) lastWake() protocol.BotWakeParams {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.wakeParams) == 0 {
		return protocol.BotWakeParams{}
	}
	return h.wakeParams[len(h.wakeParams)-1]
}

func (h *fakeGroupHost) workspace(hostID string) (protocol.GroupWorkspaceSnapshot, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ws, ok := h.workspaces[hostID]
	return ws, ok
}

func (h *fakeGroupHost) eventLog() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string(nil), h.events...)
}

func (h *fakeGroupHost) clearEvents() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.events = nil
}

func (h *fakeGroupHost) closeCallsSnapshot() []protocol.GroupMemberCloseParams {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]protocol.GroupMemberCloseParams(nil), h.closeCalls...)
}

var fakeGroupAttachmentSeq atomic.Int64

// fakeSafeGroupAttachmentName mirrors the host's ASCII sanitizer closely
// enough for API tests: 96 bytes including the extension.
func fakeSafeGroupAttachmentName(name string, kind imagex.Kind) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "." || base == ".." || base == "" {
		base = "image"
	}
	var builder strings.Builder
	for _, r := range base {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' ||
			r == '.' || r == '-' || r == '_' {
			builder.WriteByte(byte(r))
		} else {
			builder.WriteByte('_')
		}
		if builder.Len() >= 96 {
			break
		}
	}
	out := builder.String()
	if out == "" || out == "." || out == ".." {
		out = "image"
	}
	ext := imagex.ExtensionForKind(kind)
	if ext != "" && imagex.KindForPath(out) != kind {
		maxStem := 96 - len(ext)
		if len(out) > maxStem {
			out = out[:maxStem]
		}
		if out == "" || out == "." || out == ".." {
			out = "image"
		}
		if len(out) > maxStem {
			out = out[:maxStem]
		}
		out += ext
	}
	return out
}

var fakePNGBytes = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
	0x54, 0x78, 0xda, 0x63, 0x60, 0x60, 0x60, 0xf8,
	0x0f, 0x00, 0x01, 0x04, 0x01, 0x00, 0x18, 0xdd,
	0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
	0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
}

func (h *fakeGroupHost) handler(_ context.Context, method string, params json.RawMessage) (any, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch method {
	case protocol.MethodBotList:
		out := make([]protocol.BotSnapshot, 0, len(h.bots))
		for _, bot := range h.bots {
			out = append(out, bot)
		}
		return protocol.BotListResult{Bots: out, WorkspaceRoot: "/data/bots"}, nil
	case protocol.MethodBotCreate:
		var req protocol.BotCreateParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid create bot request")
		}
		name := strings.TrimSpace(req.Name)
		if name == "" {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "name is required")
		}
		slug := strings.ToLower(name)
		var b strings.Builder
		for _, r := range slug {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
				b.WriteRune(r)
			} else {
				b.WriteByte('_')
			}
		}
		base := "bot_" + b.String()
		id := base
		for suffix := 2; h.bots[id].ID != ""; suffix++ {
			id = fmt.Sprintf("%s_%d", base, suffix)
		}
		now := time.Now().UTC()
		mode := strings.TrimSpace(req.PermissionMode)
		if mode == "" {
			mode = "ask"
		}
		manage := protocol.DefaultBotManageBots()
		if req.ManageBots != nil {
			manage = req.ManageBots.Resolve(protocol.DefaultBotManageBots())
		}
		snapshot := protocol.BotSnapshot{
			ID: id, Name: name, Role: req.Role, AvatarShape: "orb", AvatarColor: "ink",
			Harness: req.Harness, ProviderID: req.ProviderID, PermissionMode: mode,
			Model: req.Model, Instructions: req.Instructions,
			WorkspacePath: "/data/bots/" + id, WorkspaceManaged: true,
			ManageBots: &manage, CreatedBy: req.CreatedBy,
			CreatedAt: now, UpdatedAt: now,
		}
		h.bots[id] = snapshot
		return snapshot, nil
	case protocol.MethodBotUpdate:
		var req protocol.BotUpdateParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid update bot request")
		}
		bot, ok := h.bots[req.BotID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		if req.Name != nil && strings.TrimSpace(*req.Name) == "" {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "name must be 1-200 characters")
		}
		if req.Name != nil {
			bot.Name = *req.Name
		}
		if req.Role != nil {
			bot.Role = *req.Role
		}
		if req.Harness != nil {
			bot.Harness = *req.Harness
		}
		if req.ProviderID != nil {
			bot.ProviderID = *req.ProviderID
		}
		if req.PermissionMode != nil {
			bot.PermissionMode = *req.PermissionMode
		}
		if req.Model != nil {
			bot.Model = *req.Model
		}
		if req.Instructions != nil {
			bot.Instructions = *req.Instructions
		}
		if req.CoordinatorApprovals != nil {
			bot.CoordinatorApprovals = *req.CoordinatorApprovals
		}
		if req.ManageBots != nil {
			current := protocol.DefaultBotManageBots()
			if bot.ManageBots != nil {
				current = *bot.ManageBots
			}
			resolved := req.ManageBots.Resolve(current)
			bot.ManageBots = &resolved
		}
		bot.UpdatedAt = time.Now().UTC()
		h.bots[req.BotID] = bot
		return bot, nil
	case protocol.MethodBotGet:
		var req protocol.BotIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot id")
		}
		bot, ok := h.bots[req.BotID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		return bot, nil
	case protocol.MethodBotDelete:
		var req protocol.BotIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot id")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		delete(h.bots, req.BotID)
		for id, sess := range h.sessions {
			if sess.BotID == req.BotID {
				delete(h.seatIndex, sess.GroupID+"\x00"+sess.BotID)
				delete(h.sessions, id)
			}
		}
		return protocol.BotDeleteResult{Deleted: true}, nil
	case protocol.MethodBotChats:
		var req protocol.BotIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot id")
		}
		sessions := append([]protocol.SessionSnapshot(nil), h.botChatSessions[req.BotID]...)
		if sessions == nil {
			sessions = []protocol.SessionSnapshot{}
		}
		return protocol.BotChatsResult{Sessions: sessions}, nil
	case protocol.MethodRepoGet:
		var req protocol.RepoIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid repo")
		}
		return protocol.RepoSnapshot{
			ID: req.RepoID, Name: "iCode", Path: "/work/icode", DefaultBranch: "main", Available: true,
		}, nil
	case protocol.MethodWorkerStart:
		var req protocol.WorkerStartParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid worker start")
		}
		return protocol.WorkerStartResult{
			Worktree: protocol.WorktreeSnapshot{
				ID: "wt_group_worker", RepoID: req.RepoID, Kind: "managed",
				Path: "/work/wt_group_worker", Branch: "icode/wt_group_worker", State: "ready",
			},
			Session: protocol.SessionSnapshot{
				ID: "ses_group_worker", WorktreeID: "wt_group_worker", Title: req.Title,
				Kind: "chat", Harness: req.Harness, State: "live",
				Activity: protocol.ActivitySummary{State: "working"},
			},
			TurnID: "trn_group_worker",
		}, nil
	case protocol.MethodGroupWorkspaceCreate:
		var req protocol.GroupWorkspaceCreateParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid workspace create")
		}
		for _, ws := range h.workspaces {
			if ws.GroupID == req.GroupID || ws.Folder == req.Folder {
				return nil, protocol.Errorf(protocol.ErrBotConflict, "that workspace path is already used")
			}
		}
		now := time.Now().UTC()
		ws := protocol.GroupWorkspaceSnapshot{
			GroupID: req.GroupID, Name: req.Name, Folder: req.Folder,
			WorkspacePath: "/data/hosts/" + h.hostName + "/bots/" + req.Folder,
			CreatedAt:     now, UpdatedAt: now,
		}
		h.workspaces[req.GroupID] = ws
		h.workspaceCreateCalls = append(h.workspaceCreateCalls, req)
		return ws, nil
	case protocol.MethodGroupWorkspaceDelete:
		var req protocol.GroupWorkspaceDeleteParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid workspace delete")
		}
		h.workspaceDeleteCalls = append(h.workspaceDeleteCalls, req.GroupID)
		h.events = append(h.events, "workspace-delete:"+req.GroupID)
		if h.deleteWorkspaceErr != nil {
			return nil, h.deleteWorkspaceErr
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		for _, sess := range h.sessions {
			if sess.GroupID == req.GroupID && sess.State == "live" {
				return nil, protocol.Errorf(protocol.ErrGroupConflict, "group workspace still has active member sessions")
			}
		}
		delete(h.workspaces, req.GroupID)
		return map[string]any{"ok": true}, nil
	case protocol.MethodGroupMemberSession:
		var req protocol.GroupMemberSessionParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid member session")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		key := req.GroupID + "\x00" + req.BotID
		if id := h.seatIndex[key]; id != "" {
			if sess, ok := h.sessions[id]; ok {
				if sess.State == "live" {
					return h.snapshotLocked(sess), nil
				}
				if req.Resume == nil || *req.Resume {
					sess.State = "live"
					return h.snapshotLocked(sess), nil
				}
				// Former seat stays as read-only history; a fresh membership
				// below creates a new seat.
				delete(h.seatIndex, key)
			}
		}
		h.seatSeq++
		sess := &fakeGroupSession{
			ID: fmt.Sprintf("ses_seat_%s_%d", h.hostName, h.seatSeq), BotID: req.BotID,
			GroupID: req.GroupID, Title: req.Title, State: "live", Activity: "idle",
		}
		h.sessions[sess.ID] = sess
		h.seatIndex[key] = sess.ID
		return h.snapshotLocked(sess), nil
	case protocol.MethodGroupMemberClose:
		var req protocol.GroupMemberCloseParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid member close")
		}
		h.closeCalls = append(h.closeCalls, req)
		h.events = append(h.events, fmt.Sprintf("close:%s:keepHistory=%t", req.BotID, req.KeepHistory))
		if h.closeErr != nil {
			return nil, h.closeErr
		}
		key := req.GroupID + "\x00" + req.BotID
		removed := 0
		if id := h.seatIndex[key]; id != "" {
			if sess, ok := h.sessions[id]; ok && req.KeepHistory {
				if sess.State == "live" {
					sess.State = "exited"
					sess.Activity = "idle"
				}
				return protocol.GroupMemberCloseResult{Removed: 0}, nil
			}
			delete(h.seatIndex, key)
			delete(h.sessions, id)
			removed++
		}
		return protocol.GroupMemberCloseResult{Removed: removed}, nil
	case protocol.MethodGroupMemberTurnFiles:
		var req protocol.GroupMemberTurnFilesParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid turn files")
		}
		h.turnFilesCalls = append(h.turnFilesCalls, req)
		files := h.turnFiles[req.SessionID+"\x00"+req.TurnID]
		if files == nil {
			files = []protocol.GroupTurnFile{}
		}
		return protocol.GroupMemberTurnFilesResult{Files: files}, nil
	case protocol.MethodBotWake:
		var req protocol.BotWakeParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid wake")
		}
		h.wakeParams = append(h.wakeParams, req)
		sess, ok := h.sessions[req.ChatID]
		if !ok {
			return protocol.BotWakeResult{Delivered: false, Reason: "missing"}, nil
		}
		if sess.BotID != req.BotID {
			return nil, protocol.Errorf(protocol.ErrForbidden, "chat does not belong to this bot")
		}
		wire := h.snapshotLocked(sess)
		if sess.State != "live" {
			return protocol.BotWakeResult{Delivered: false, Reason: "not_live", Session: &wire}, nil
		}
		if reason := h.busyReasons[sess.ID]; reason != "" {
			return protocol.BotWakeResult{Delivered: false, Reason: reason, Session: &wire}, nil
		}
		if sess.TurnState == "streaming" || sess.Activity == "working" {
			return protocol.BotWakeResult{Delivered: false, Reason: "busy", Session: &wire}, nil
		}
		if sess.TurnState == "waiting_input" || sess.Activity == "waiting" {
			return protocol.BotWakeResult{Delivered: false, Reason: "waiting", Session: &wire}, nil
		}
		h.turnSeq++
		sess.TurnID = fmt.Sprintf("trn_seat_%d", h.turnSeq)
		sess.TurnState = "streaming"
		sess.Activity = "working"
		sess.StreamingText = ""
		sess.Reply = ""
		sess.TurnError = ""
		sess.Items = nil
		sess.Requests = nil
		sess.Origin = req.Origin
		sess.OriginRef = req.OriginRef
		return protocol.BotWakeResult{Delivered: true, TurnID: sess.TurnID, Session: &wire}, nil
	case protocol.MethodSessionGet:
		var req protocol.SessionIDParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid session")
		}
		sess, ok := h.sessions[req.SessionID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		return h.snapshotLocked(sess), nil
	case protocol.MethodSessionChatHistory:
		var req protocol.SessionChatHistoryParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid history")
		}
		sess, ok := h.sessions[req.SessionID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		var turns []protocol.ChatTurnSnapshot
		if sess.TurnID != "" {
			turn := protocol.ChatTurnSnapshot{
				TurnID: sess.TurnID, State: sess.TurnState, Prompt: sess.Prompt,
				ErrorCode: sess.TurnError, ErrorMessage: sess.TurnError,
				Origin: sess.Origin, OriginRef: sess.OriginRef,
			}
			if sess.TurnState == "waiting_input" {
				turn.State = "waiting_input"
			}
			turns = append(turns, turn)
		}
		var items []protocol.ChatItemSnapshot
		if sess.Reply != "" && sess.TurnState == "completed" {
			payload, _ := json.Marshal(map[string]any{"messageId": "m_" + sess.TurnID, "text": sess.Reply})
			items = append(items, protocol.ChatItemSnapshot{
				Ordinal: 1, TurnID: sess.TurnID, Kind: "message.completed", Payload: payload,
			})
		}
		items = append(items, sess.Items...)
		requests := append([]protocol.ChatRequestSnapshot(nil), sess.Requests...)
		var streaming *protocol.ChatStreamingSnapshot
		if sess.StreamingText != "" && sess.TurnID != "" {
			streaming = &protocol.ChatStreamingSnapshot{TurnID: sess.TurnID, Text: sess.StreamingText}
		}
		return protocol.SessionChatHistoryResult{Turns: turns, Items: items, Requests: requests, Streaming: streaming}, nil
	case protocol.MethodSessionCancelTurn:
		var req protocol.SessionCancelTurnParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid cancel")
		}
		sess, ok := h.sessions[req.SessionID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		sess.CancelCalls = append(sess.CancelCalls, req.TurnID)
		if sess.TurnID == req.TurnID {
			sess.TurnState = "cancelled"
			sess.Activity = "idle"
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionSteer:
		var req protocol.SessionSteerParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid steer")
		}
		sess, ok := h.sessions[req.SessionID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		if sess.TurnState != "streaming" && sess.TurnState != "waiting_input" {
			return nil, protocol.Errorf(protocol.ErrChatTurnNotActive, "no active turn to steer")
		}
		sess.SteerCalls = append(sess.SteerCalls, req)
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionRespondPermission:
		var req protocol.SessionRespondPermissionParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid permission response")
		}
		sess, ok := h.sessions[req.SessionID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		sess.PermissionResp = append(sess.PermissionResp, req)
		for index := range sess.Requests {
			if sess.Requests[index].RequestID != req.RequestID || sess.Requests[index].State != "pending" {
				continue
			}
			raw, _ := json.Marshal(map[string]any{"requestId": req.RequestID, "decision": req.Decision})
			sess.Requests[index].State = "answered"
			sess.Requests[index].Response = raw
			sess.TurnState = "streaming"
			sess.Activity = "working"
			return map[string]any{"ok": true}, nil
		}
		return nil, protocol.Errorf(protocol.ErrChatRequestResolved, "request already resolved")
	case protocol.MethodSessionRespondQuestion:
		var req protocol.SessionRespondQuestionParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid question response")
		}
		sess, ok := h.sessions[req.SessionID]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		sess.QuestionResp = append(sess.QuestionResp, req)
		for index := range sess.Requests {
			if sess.Requests[index].RequestID != req.RequestID || sess.Requests[index].State != "pending" {
				continue
			}
			raw, _ := json.Marshal(map[string]any{"requestId": req.RequestID, "answers": req.Answers})
			sess.Requests[index].State = "answered"
			sess.Requests[index].Response = raw
			sess.TurnState = "streaming"
			sess.Activity = "working"
			return map[string]any{"ok": true}, nil
		}
		return nil, protocol.Errorf(protocol.ErrChatRequestResolved, "request already resolved")
	case protocol.MethodGroupFileList:
		var req protocol.GroupFileListParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group file list")
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		if strings.Contains(req.Path, "..") || strings.HasPrefix(req.Path, "/") {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "invalid file path")
		}
		entries := h.groupListings[req.GroupID][req.Path]
		if entries == nil {
			entries = []protocol.FileEntry{}
		}
		return protocol.FileListing{Path: req.Path, Entries: entries}, nil
	case protocol.MethodGroupFileRead:
		var req protocol.GroupFileReadParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group file read")
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		if strings.Contains(req.Path, "..") || strings.HasPrefix(req.Path, "/") {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "invalid file path")
		}
		file, ok := h.groupFiles[req.GroupID][req.Path]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
		}
		return protocol.FileContent{
			Path: req.Path, Data: file.data, Size: int64(len(file.data)), ETag: "etag-" + req.Path,
			Binary: false, TooLarge: false,
		}, nil
	case protocol.MethodGroupFileStat:
		var req protocol.GroupFileStatParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group file stat")
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		file, ok := h.groupFiles[req.GroupID][req.Path]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
		}
		return protocol.FileStatResult{
			Path: req.Path, Kind: "file", Size: int64(len(file.data)), ETag: "etag-" + req.Path,
		}, nil
	case protocol.MethodGroupFileRange:
		var req protocol.GroupFileRangeParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group file range")
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		file, ok := h.groupFiles[req.GroupID][req.Path]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
		}
		return fakeFileRange(req.Path, []byte(file.data), req.Offset, req.Length), nil
	case protocol.MethodGroupFilePreview:
		var req protocol.GroupFilePreviewParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group file preview")
		}
		h.groupPreviewCalls = append(h.groupPreviewCalls, req)
		if h.groupPreviewErr != nil {
			return nil, h.groupPreviewErr
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		return protocol.FilePreviewResult{
			Path: req.Path, DataB64: base64.StdEncoding.EncodeToString(fakePNGBytes),
			Size: int64(len(fakePNGBytes)), ETag: "etag-" + req.Path,
		}, nil
	case protocol.MethodGroupAttachmentUpload:
		var req protocol.GroupAttachmentUploadParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group attachment upload")
		}
		h.uploadCalls = append(h.uploadCalls, req)
		if h.uploadErr != nil {
			return nil, h.uploadErr
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		data, err := protocol.DecodeBase64(req.DataB64, protocol.MaxChatAttachmentBytes)
		if err != nil || len(data) == 0 {
			return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "attachment data is invalid")
		}
		mime := imagex.NormalizeMIME(req.Mime)
		kind, ok := imagex.KindForMIME(mime)
		if !ok || !imagex.Validate(kind, data) {
			return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "unsupported media type")
		}
		name := fakeSafeGroupAttachmentName(req.Name, kind)
		id := fmt.Sprintf("gatt_%024x", fakeGroupAttachmentSeq.Add(1))
		result := protocol.GroupAttachmentUploadResult{
			AttachmentID: id, Name: name, Mime: mime, Size: int64(len(data)),
			Path: ".icode/attachments/" + id + "-" + name,
		}
		if h.uploadResultOverride != nil {
			result = *h.uploadResultOverride
		}
		attachment := fakeGroupAttachment{
			ID: result.AttachmentID, Name: result.Name, Mime: result.Mime,
			Size: result.Size, Path: result.Path, Data: data,
		}
		if h.attachments[req.GroupID] == nil {
			h.attachments[req.GroupID] = make(map[string]fakeGroupAttachment)
		}
		h.attachments[req.GroupID][result.AttachmentID] = attachment
		return result, nil
	case protocol.MethodGroupAttachmentDelete:
		var req protocol.GroupAttachmentDeleteParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid group attachment delete")
		}
		h.deleteAttachmentCalls = append(h.deleteAttachmentCalls, req)
		if h.deleteAttachmentErr != nil {
			return nil, h.deleteAttachmentErr
		}
		if _, ok := h.workspaces[req.GroupID]; !ok {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		if group := h.attachments[req.GroupID]; group != nil {
			if attachment, ok := group[req.AttachmentID]; ok && attachment.Path == req.Path {
				delete(group, req.AttachmentID)
			}
		}
		return protocol.GroupAttachmentDeleteResult{OK: true}, nil
	case protocol.MethodSessionStageFile:
		var req protocol.SessionStageFileParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid stage file request")
		}
		h.stageFileCalls = append(h.stageFileCalls, req)
		if h.stageFileErr != nil {
			return nil, h.stageFileErr
		}
		if _, ok := h.sessions[req.SessionID]; !ok {
			return nil, protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		data, err := protocol.DecodeBase64(req.Data, protocol.MaxChatStagedFileBytes)
		if err != nil {
			return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "invalid file data")
		}
		name := filepath.Base(strings.TrimSpace(req.Name))
		if name == "." || name == ".." || name == "" {
			name = "file"
		}
		h.stageSeq++
		if h.stageSeq > 1 {
			name = fmt.Sprintf("%d-%s", h.stageSeq, name)
		}
		return protocol.SessionStageFileResult{Path: ".icode/drops/" + name, Name: name, Size: int64(len(data))}, nil
	case protocol.MethodBotFileList:
		var req protocol.BotFileListParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot file list")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		entries := h.botListings[req.BotID][req.Path]
		if entries == nil {
			entries = []protocol.FileEntry{}
		}
		return protocol.FileListing{Path: req.Path, Entries: entries}, nil
	case protocol.MethodBotFileRead:
		var req protocol.BotFileReadParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot file read")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		data, ok := h.botContents[req.BotID][req.Path]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
		}
		return protocol.FileContent{
			Path: req.Path, Data: data, Size: int64(len(data)), ETag: "etag-" + req.Path,
			Binary: false, TooLarge: false,
		}, nil
	case protocol.MethodBotFileStat:
		var req protocol.BotFileStatParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot file stat")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		data, ok := h.botContents[req.BotID][req.Path]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
		}
		return protocol.FileStatResult{
			Path: req.Path, Kind: "file", Size: int64(len(data)), ETag: "etag-" + req.Path,
		}, nil
	case protocol.MethodBotFileRange:
		var req protocol.BotFileRangeParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot file range")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		data, ok := h.botContents[req.BotID][req.Path]
		if !ok {
			return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
		}
		return fakeFileRange(req.Path, []byte(data), req.Offset, req.Length), nil
	case protocol.MethodBotFilePreview:
		var req protocol.BotFilePreviewParams
		if err := protocol.Decode(params, &req); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot file preview")
		}
		if _, ok := h.bots[req.BotID]; !ok {
			return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		return protocol.FilePreviewResult{
			Path: req.Path, DataB64: base64.StdEncoding.EncodeToString(fakePNGBytes),
			Size: int64(len(fakePNGBytes)), ETag: "etag-" + req.Path,
		}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func fakeFileRange(path string, data []byte, offset, length int64) protocol.FileRangeResult {
	size := int64(len(data))
	if offset > size {
		offset = size
	}
	end := offset + length
	if end > size {
		end = size
	}
	chunk := data[offset:end]
	return protocol.FileRangeResult{
		Path: path, Offset: offset, Length: int64(len(chunk)), Size: size,
		EOF: end >= size, ETag: "etag-" + path,
		DataB64: protocol.EncodeBase64(chunk),
	}
}

type groupTestEnv struct {
	app     *Server
	server  *httptest.Server
	hosts   map[string]*fakeGroupHost
	tokens  map[string]string
	conns   map[string]*protocol.Conn
	nextSeq int
}

func newGroupTestEnv(t *testing.T) *groupTestEnv {
	t.Helper()
	return newGroupTestEnvWithLogger(t, nil)
}

func newGroupTestEnvWithLogger(t *testing.T, logger *slog.Logger) *groupTestEnv {
	t.Helper()
	opts := Options{
		DataDir: t.TempDir(), MasterKey: []byte("01234567890123456789012345678901"), AdminToken: "admin_test",
		DispatchPollInterval: time.Hour, GroupPollInterval: time.Hour,
	}
	if logger != nil {
		opts.Logger = logger
	}
	app, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	server := httptest.NewServer(app.Handler())
	t.Cleanup(server.Close)
	return &groupTestEnv{
		app: app, server: server,
		hosts:  make(map[string]*fakeGroupHost),
		tokens: make(map[string]string),
		conns:  make(map[string]*protocol.Conn),
	}
}

func (e *groupTestEnv) enrollHost(t *testing.T, name string, bots ...protocol.BotSnapshot) *fakeGroupHost {
	t.Helper()
	hostID, hostToken := enrollHost(t, e.server)
	host := newFakeGroupHost(hostID, name, bots...)
	conn := connectFakeHost(t, e.app, e.server.URL, hostID, hostToken, host.handler)
	e.hosts[hostID] = host
	e.tokens[hostID] = hostToken
	e.conns[hostID] = conn
	return host
}

func (e *groupTestEnv) reconnectHost(t *testing.T, host *fakeGroupHost) {
	t.Helper()
	conn := connectFakeHost(t, e.app, e.server.URL, host.hostID, e.tokens[host.hostID], host.handler)
	e.conns[host.hostID] = conn
}

func (e *groupTestEnv) disconnectHost(t *testing.T, host *fakeGroupHost) {
	t.Helper()
	if conn := e.conns[host.hostID]; conn != nil {
		conn.CloseNow()
	}
	deadline := time.Now().Add(2 * time.Second)
	for e.app.hosts.IsOnline(host.hostID) {
		if time.Now().After(deadline) {
			t.Fatal("host did not go offline")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func decodeGroup(t *testing.T, data []byte) BotGroupSnapshot {
	t.Helper()
	var response struct {
		Group BotGroupSnapshot `json:"group"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatalf("decode group: %v (%s)", err, data)
	}
	return response.Group
}

func decodeGroups(t *testing.T, data []byte) []BotGroupSummary {
	t.Helper()
	var response struct {
		Groups []BotGroupSummary `json:"groups"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatalf("decode groups: %v (%s)", err, data)
	}
	return response.Groups
}

func groupHTTP(t *testing.T, e *groupTestEnv, method, path string, body any) (int, []byte) {
	t.Helper()
	return adminDo(t, e.server, method, path, body)
}

func (e *groupTestEnv) tick(t *testing.T) {
	t.Helper()
	e.app.groups.runTick(context.Background())
}

func (e *groupTestEnv) createRoom(t *testing.T, hostID, name string, members ...map[string]string) BotGroupSnapshot {
	t.Helper()
	status, body := groupHTTP(t, e, "POST", "/v1/hosts/"+hostID+"/groups", map[string]any{
		"name": name, "members": members,
	})
	if status != 200 {
		t.Fatalf("create room: %d %s", status, body)
	}
	return decodeGroup(t, body)
}

func (e *groupTestEnv) createRoomWithReplyMode(t *testing.T, hostID, name string, replyMode any, members ...map[string]string) BotGroupSnapshot {
	t.Helper()
	status, body := groupHTTP(t, e, "POST", "/v1/hosts/"+hostID+"/groups", map[string]any{
		"name": name, "members": members, "replyMode": replyMode,
	})
	if status != 200 {
		t.Fatalf("create room with reply mode: %d %s", status, body)
	}
	return decodeGroup(t, body)
}

func (e *groupTestEnv) post(t *testing.T, groupID, text string) BotGroupSnapshot {
	t.Helper()
	status, body := groupHTTP(t, e, "POST", "/v1/groups/"+groupID+"/posts", map[string]any{"text": text})
	if status != 200 {
		t.Fatalf("post: %d %s", status, body)
	}
	return decodeGroup(t, body)
}

func (e *groupTestEnv) uploadGroupAttachment(
	t *testing.T, groupID, name, mime string, data []byte,
) (int, []byte) {
	t.Helper()
	query := url.Values{}
	query.Set("name", name)
	req, err := http.NewRequest(http.MethodPost,
		e.server.URL+"/v1/groups/"+groupID+"/attachments?"+query.Encode(), bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	req.Header.Set("Content-Type", mime)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, body
}

func decodeGroupAttachmentUpload(t *testing.T, data []byte) BotGroupAttachmentUpload {
	t.Helper()
	var response struct {
		Attachment BotGroupAttachmentUpload `json:"attachment"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatalf("decode attachment upload: %v (%s)", err, data)
	}
	return response.Attachment
}

func (e *groupTestEnv) getGroup(t *testing.T, groupID string) BotGroupSnapshot {
	t.Helper()
	status, body := groupHTTP(t, e, "GET", "/v1/groups/"+groupID, nil)
	if status != 200 {
		t.Fatalf("get group: %d %s", status, body)
	}
	return decodeGroup(t, body)
}

func (e *groupTestEnv) turnRows(t *testing.T, groupID, turnID string) *BotGroupFrozenTurnSnapshot {
	t.Helper()
	status, body := groupHTTP(t, e, http.MethodGet,
		"/v1/groups/"+groupID+"/turns/"+url.PathEscape(turnID)+"/rows", nil)
	if status != http.StatusOK {
		t.Fatalf("turn rows %s: %d %s", turnID, status, body)
	}
	var result BotGroupTurnRowsSnapshot
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatalf("decode turn rows: %v (%s)", err, body)
	}
	return result.Frozen
}

func (e *groupTestEnv) fileIndex(t *testing.T, groupID string) BotGroupFileIndexSnapshot {
	t.Helper()
	status, body := groupHTTP(t, e, http.MethodGet, "/v1/groups/"+groupID+"/file-index", nil)
	if status != http.StatusOK {
		t.Fatalf("file index: %d %s", status, body)
	}
	var result BotGroupFileIndexSnapshot
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatalf("decode file index: %v (%s)", err, body)
	}
	return result
}

func (e *groupTestEnv) transcriptPage(
	t *testing.T, groupID string, beforeSequence int64, limit int,
) BotGroupTranscriptPage {
	t.Helper()
	path := "/v1/groups/" + groupID + "/transcript"
	query := url.Values{}
	if beforeSequence > 0 {
		query.Set("beforeSequence", strconv.FormatInt(beforeSequence, 10))
	}
	if limit > 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	status, body := groupHTTP(t, e, http.MethodGet, path, nil)
	if status != http.StatusOK {
		t.Fatalf("transcript: %d %s", status, body)
	}
	var page BotGroupTranscriptPage
	if err := json.Unmarshal(body, &page); err != nil {
		t.Fatalf("decode transcript: %v (%s)", err, body)
	}
	return page
}

func findMember(snap BotGroupSnapshot, botID string) *BotGroupMemberSnapshot {
	for index := range snap.Members {
		if snap.Members[index].BotID == botID {
			return &snap.Members[index]
		}
	}
	return nil
}

func findPost(snap BotGroupSnapshot, postID string) *BotGroupPostSnapshot {
	for index := range snap.Posts {
		if snap.Posts[index].ID == postID {
			return &snap.Posts[index]
		}
	}
	return nil
}
