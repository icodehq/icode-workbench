package api

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (s *Server) handleHostGroupsList(w http.ResponseWriter, r *http.Request) {
	summaries, err := s.groups.listSummaries(r.Context(), r.PathValue("hostId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if summaries == nil {
		summaries = []BotGroupSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": summaries})
}

func (s *Server) handleGroupCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name         string             `json:"name"`
		MemberBotIDs []string           `json:"memberBotIds"`
		ReplyMode    *BotGroupReplyMode `json:"replyMode"`
		Members      []struct {
			HostID string `json:"hostId"`
			BotID  string `json:"botId"`
		} `json:"members"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	hostID := r.PathValue("hostId")
	inputs := make([]groupMemberInput, 0, len(body.MemberBotIDs)+len(body.Members))
	for _, botID := range body.MemberBotIDs {
		inputs = append(inputs, groupMemberInput{HostID: hostID, BotID: botID})
	}
	for _, member := range body.Members {
		inputs = append(inputs, groupMemberInput{HostID: member.HostID, BotID: member.BotID})
	}
	snap, err := s.groups.createGroup(r.Context(), hostID, body.Name, inputs, body.ReplyMode)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupGet(w http.ResponseWriter, r *http.Request) {
	shellOnly := false
	if raw := r.URL.Query().Get("shell"); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid shell")
			return
		}
		shellOnly = value
	}
	var (
		snap BotGroupSnapshot
		err  error
	)
	if shellOnly {
		snap, err = s.groups.snapshotShell(r.Context(), r.PathValue("groupId"))
	} else {
		snap, err = s.groups.snapshot(r.Context(), r.PathValue("groupId"))
	}
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func parseGroupNonNegativeInt(query url.Values, name string) (int, error) {
	raw := query.Get(name)
	if raw == "" {
		return 0, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 0 {
		return 0, protocol.Errorf(protocol.ErrInvalidRequest, "invalid "+name)
	}
	return value, nil
}

func (s *Server) handleGroupTranscript(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	var beforeSequence int64
	if raw := query.Get("beforeSequence"); raw != "" {
		value, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || value <= 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid beforeSequence")
			return
		}
		beforeSequence = value
	}
	limit, err := parseGroupNonNegativeInt(query, "limit")
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	page, err := s.groups.transcriptPage(r.Context(), r.PathValue("groupId"), beforeSequence, limit)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleGroupTurnRows(w http.ResponseWriter, r *http.Request) {
	turnID := r.PathValue("turnId")
	frozen, err := s.groups.turnRows(r.Context(), r.PathValue("groupId"), turnID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, BotGroupTurnRowsSnapshot{TurnID: turnID, Frozen: frozen})
}

func (s *Server) handleGroupFileIndex(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	offset, err := parseGroupNonNegativeInt(query, "offset")
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	limit, err := parseGroupNonNegativeInt(query, "limit")
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	index, err := s.groups.fileIndex(r.Context(), r.PathValue("groupId"), offset, limit)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, index)
}

func (s *Server) handleGroupItems(w http.ResponseWriter, r *http.Request) {
	memberID := strings.TrimSpace(r.URL.Query().Get("memberId"))
	items, err := s.groups.items(r.Context(), r.PathValue("groupId"), memberID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleGroupPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name             *string            `json:"name"`
		ReplyMode        *BotGroupReplyMode `json:"replyMode"`
		ExpectedRevision *int               `json:"expectedRevision"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.groups.updateGroup(r.Context(), r.PathValue("groupId"), body.Name, body.ReplyMode, body.ExpectedRevision)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.groups.deleteGroup(r.Context(), r.PathValue("groupId")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (s *Server) handleGroupStop(w http.ResponseWriter, r *http.Request) {
	var body struct {
		MemberID string `json:"memberId"`
	}
	if err := decodeJSON(r, &body); err != nil && !errors.Is(err, errRequestBodyEmpty) {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.groups.stopGroup(r.Context(), r.PathValue("groupId"), body.MemberID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupQueueResume(w http.ResponseWriter, r *http.Request) {
	var body struct {
		MemberID string `json:"memberId"`
	}
	if err := decodeJSON(r, &body); err != nil && !errors.Is(err, errRequestBodyEmpty) {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.groups.resumeGroupQueue(r.Context(), r.PathValue("groupId"), body.MemberID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupTurnSteer(w http.ResponseWriter, r *http.Request) {
	snap, err := s.groups.steerGroupTurn(r.Context(), r.PathValue("groupId"), r.PathValue("turnId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupTurnSendNow(w http.ResponseWriter, r *http.Request) {
	snap, err := s.groups.sendGroupTurnNow(r.Context(), r.PathValue("groupId"), r.PathValue("turnId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupTurnQueueUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text string `json:"text"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.groups.updateGroupQueueText(r.Context(), r.PathValue("groupId"), r.PathValue("turnId"), body.Text)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupTurnQueueDelete(w http.ResponseWriter, r *http.Request) {
	snap, err := s.groups.removeGroupQueuedTurn(r.Context(), r.PathValue("groupId"), r.PathValue("turnId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupPostCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text        string   `json:"text"`
		Attachments []string `json:"attachments"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.groups.createPost(r.Context(), r.PathValue("groupId"), body.Text, body.Attachments)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupAttachmentUpload(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, protocol.MaxChatAttachmentBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrInvalidRequest, "attachment is too large")
		return
	}
	name := r.URL.Query().Get("name")
	upload, err := s.groups.uploadGroupAttachment(r.Context(), r.PathValue("groupId"), name, r.Header.Get("Content-Type"), body)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"attachment": upload})
}

func (s *Server) handleGroupAttachmentDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.groups.deleteGroupAttachment(r.Context(), r.PathValue("groupId"), r.PathValue("attachmentId")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleGroupTurnRetry(w http.ResponseWriter, r *http.Request) {
	snap, err := s.groups.retryGroupTurn(r.Context(), r.PathValue("groupId"), r.PathValue("turnId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupMemberAdd(w http.ResponseWriter, r *http.Request) {
	var body struct {
		HostID string `json:"hostId"`
		BotID  string `json:"botId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.groups.addMember(r.Context(), r.PathValue("groupId"), body.HostID, body.BotID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupMemberRemove(w http.ResponseWriter, r *http.Request) {
	snap, err := s.groups.removeMember(r.Context(), r.PathValue("groupId"), r.PathValue("memberId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func (s *Server) handleGroupRequestRespond(w http.ResponseWriter, r *http.Request) {
	var body groupRespondInput
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	actor := groupActorName(r)
	snap, err := s.groups.respondGroupRequest(r.Context(), r.PathValue("groupId"),
		r.PathValue("requestId"), body, actor)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"group": snap})
}

func groupActorName(r *http.Request) string {
	if identity, ok := identityFrom(r.Context()); ok && !identity.ViaAdminToken {
		if name := strings.TrimSpace(identity.User.Name); name != "" {
			return name
		}
	}
	return "You"
}

func parseGroupFileListParams(groupID string, query url.Values) (protocol.GroupFileListParams, error) {
	params := protocol.GroupFileListParams{GroupID: groupID, Path: query.Get("path")}
	for name, target := range map[string]*bool{
		"hideIgnored":  &params.HideIgnored,
		"hideDotfiles": &params.HideDotfiles,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return params, protocol.Errorf(protocol.ErrInvalidRequest, "invalid "+name)
		}
		*target = value
	}
	params.Revision = query.Get("revision")
	switch sort := query.Get("sort"); sort {
	case "", "name", "type", "modified":
		params.Sort = sort
	default:
		return params, protocol.Errorf(protocol.ErrInvalidRequest, "invalid sort")
	}
	switch direction := query.Get("direction"); direction {
	case "", "asc", "desc":
		params.Direction = direction
	default:
		return params, protocol.Errorf(protocol.ErrInvalidRequest, "invalid direction")
	}
	for name, target := range map[string]*int{
		"offset": &params.Offset,
		"limit":  &params.Limit,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 {
			return params, protocol.Errorf(protocol.ErrInvalidRequest, "invalid "+name)
		}
		*target = value
	}
	return params, nil
}

func (s *Server) handleGroupFileList(w http.ResponseWriter, r *http.Request) {
	groupID := r.PathValue("groupId")
	params, err := parseGroupFileListParams(groupID, r.URL.Query())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	group, err := s.groups.requireGroup(r.Context(), groupID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.FileListing
	if err := s.groups.callHost(r.Context(), group.HostID, protocol.MethodGroupFileList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGroupFileRead(w http.ResponseWriter, r *http.Request) {
	groupID := r.PathValue("groupId")
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	group, err := s.groups.requireGroup(r.Context(), groupID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.FileContent
	if err := s.groups.callHost(r.Context(), group.HostID, protocol.MethodGroupFileRead,
		protocol.GroupFileReadParams{GroupID: groupID, Path: path}, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGroupFilePreview(w http.ResponseWriter, r *http.Request) {
	groupID := r.PathValue("groupId")
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	kind := imagex.KindForPath(path)
	if !imagex.IsRaster(kind) {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported image type")
		return
	}
	group, err := s.groups.requireGroup(r.Context(), groupID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.FilePreviewResult
	if err := s.groups.callHost(r.Context(), group.HostID, protocol.MethodGroupFilePreview,
		protocol.GroupFilePreviewParams{GroupID: groupID, Path: path}, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeGroupImagePreview(w, r, kind, result)
}

func writeGroupImagePreview(w http.ResponseWriter, r *http.Request, kind imagex.Kind, result protocol.FilePreviewResult) {
	data, err := protocol.DecodeBase64(result.DataB64, int(imagex.MaxPreviewBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrInternal, "host returned an invalid image preview")
		return
	}
	w.Header().Set("Content-Type", imagex.MIME(kind))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=0, must-revalidate")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if result.ETag != "" {
		w.Header().Set("ETag", strconv.Quote(result.ETag))
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

func (s *Server) groupMemberForFiles(ctx context.Context, groupID, memberID string) (BotGroup, BotGroupMember, error) {
	group, err := s.groups.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroup{}, BotGroupMember{}, err
	}
	member, err := s.store.getBotGroupMember(ctx, memberID)
	if err != nil || member.GroupID != group.ID {
		return BotGroup{}, BotGroupMember{}, protocol.Errorf(protocol.ErrNotFound, "member not found")
	}
	return group, member, nil
}

func (s *Server) handleGroupMemberFileList(w http.ResponseWriter, r *http.Request) {
	_, member, err := s.groupMemberForFiles(r.Context(), r.PathValue("groupId"), r.PathValue("memberId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	query := r.URL.Query()
	params := protocol.BotFileListParams{BotID: member.BotID, Path: query.Get("path")}
	for name, target := range map[string]*bool{
		"hideIgnored":  &params.HideIgnored,
		"hideDotfiles": &params.HideDotfiles,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.ParseBool(raw)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	params.Revision = query.Get("revision")
	switch sort := query.Get("sort"); sort {
	case "", "name", "type", "modified":
		params.Sort = sort
	default:
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid sort")
		return
	}
	switch direction := query.Get("direction"); direction {
	case "", "asc", "desc":
		params.Direction = direction
	default:
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid direction")
		return
	}
	for name, target := range map[string]*int{"offset": &params.Offset, "limit": &params.Limit} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	var result protocol.FileListing
	if err := s.groups.callHost(r.Context(), member.BotHostID, protocol.MethodBotFileList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGroupMemberFileRead(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	_, member, err := s.groupMemberForFiles(r.Context(), r.PathValue("groupId"), r.PathValue("memberId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.FileContent
	if err := s.groups.callHost(r.Context(), member.BotHostID, protocol.MethodBotFileRead,
		protocol.BotFileReadParams{BotID: member.BotID, Path: path}, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGroupMemberFilePreview(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	kind := imagex.KindForPath(path)
	if !imagex.IsRaster(kind) {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported image type")
		return
	}
	_, member, err := s.groupMemberForFiles(r.Context(), r.PathValue("groupId"), r.PathValue("memberId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.FilePreviewResult
	if err := s.groups.callHost(r.Context(), member.BotHostID, protocol.MethodBotFilePreview,
		protocol.BotFilePreviewParams{BotID: member.BotID, Path: path}, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeGroupImagePreview(w, r, kind, result)
}
