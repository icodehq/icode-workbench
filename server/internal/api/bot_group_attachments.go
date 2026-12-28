package api

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const groupMaxPostAttachments = 8

var groupAttachmentIDPattern = regexp.MustCompile(`^gatt_[0-9a-f]+$`)

// uploadGroupAttachment validates a pasted image, stores it in the room's
// shared workspace on the room host, and records a staged row. Anything
// rejected leaves neither a row nor a host file.
func (g *botGroupService) uploadGroupAttachment(
	ctx context.Context, groupID, name, mime string, data []byte,
) (BotGroupAttachmentUpload, error) {
	if len(data) == 0 {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "attachment is empty")
	}
	if len(data) > protocol.MaxChatAttachmentBytes {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrChatAttachmentInvalid,
			fmt.Sprintf("attachment exceeds %d bytes", protocol.MaxChatAttachmentBytes))
	}
	normalizedMime := imagex.NormalizeMIME(mime)
	kind, ok := imagex.KindForMIME(normalizedMime)
	if !ok {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "unsupported media type")
	}
	if !imagex.Validate(kind, data) {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrChatAttachmentInvalid,
			"image data does not match its media type")
	}
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupAttachmentUpload{}, err
	}
	if !g.s.hosts.IsOnline(group.HostID) {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrHostOffline, "room host is offline")
	}
	staged, err := g.s.store.countStagedBotGroupAttachments(ctx, group.ID)
	if err != nil {
		return BotGroupAttachmentUpload{}, err
	}
	if staged >= groupMaxPostAttachments {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrChatAttachmentInvalid,
			fmt.Sprintf("you can attach up to %d images", groupMaxPostAttachments))
	}
	var result protocol.GroupAttachmentUploadResult
	if err := g.callHost(ctx, group.HostID, protocol.MethodGroupAttachmentUpload,
		protocol.GroupAttachmentUploadParams{
			GroupID: group.ID, Name: name, Mime: normalizedMime, DataB64: protocol.EncodeBase64(data),
		}, &result, 30*time.Second); err != nil {
		return BotGroupAttachmentUpload{}, err
	}
	if !groupAttachmentIDPattern.MatchString(result.AttachmentID) {
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrInternal, "host returned an invalid attachment id")
	}
	if !validHostGroupAttachmentPath(result.AttachmentID, result.Path) {
		_ = g.callHost(ctx, group.HostID, protocol.MethodGroupAttachmentDelete,
			protocol.GroupAttachmentDeleteParams{GroupID: group.ID, AttachmentID: result.AttachmentID, Path: result.Path},
			nil, 15*time.Second)
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrInternal, "host returned an invalid attachment path")
	}
	if strings.TrimSpace(result.Name) == "" {
		result.Name = "image"
	}
	if imagex.NormalizeMIME(result.Mime) == "" {
		result.Mime = normalizedMime
	}
	if result.Size <= 0 {
		result.Size = int64(len(data))
	}
	now := g.now().UTC()
	rec := BotGroupAttachment{
		ID: result.AttachmentID, GroupID: group.ID, Name: result.Name, Mime: result.Mime,
		Size: result.Size, Path: result.Path, State: "staged", CreatedAt: now,
	}
	if err := g.s.store.insertBotGroupAttachment(ctx, rec); err != nil {
		_ = g.callHost(ctx, group.HostID, protocol.MethodGroupAttachmentDelete,
			protocol.GroupAttachmentDeleteParams{GroupID: group.ID, AttachmentID: rec.ID, Path: rec.Path},
			nil, 15*time.Second)
		return BotGroupAttachmentUpload{}, err
	}
	return BotGroupAttachmentUpload{
		AttachmentID: rec.ID, Name: rec.Name, Mime: rec.Mime, Size: rec.Size,
		Path: rec.Path, CreatedAt: rec.CreatedAt,
	}, nil
}

// deleteGroupAttachment removes one staged attachment row and its host file.
// Sent attachments are part of the transcript and cannot be deleted.
func (g *botGroupService) deleteGroupAttachment(ctx context.Context, groupID, attachmentID string) error {
	attachmentID = strings.TrimSpace(attachmentID)
	if !groupAttachmentIDPattern.MatchString(attachmentID) {
		return protocol.Errorf(protocol.ErrChatAttachmentNotFound, "attachment not found")
	}
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return err
	}
	rec, err := g.s.store.getBotGroupAttachment(ctx, group.ID, attachmentID)
	if errors.Is(err, ErrNotFound) {
		return protocol.Errorf(protocol.ErrChatAttachmentNotFound, "attachment not found")
	}
	if err != nil {
		return err
	}
	if rec.State != "staged" {
		return protocol.Errorf(protocol.ErrInvalidRequest, "attachment was already sent")
	}
	if !g.s.hosts.IsOnline(group.HostID) {
		return protocol.Errorf(protocol.ErrHostOffline, "room host is offline")
	}
	var result protocol.GroupAttachmentDeleteResult
	if err := g.callHost(ctx, group.HostID, protocol.MethodGroupAttachmentDelete,
		protocol.GroupAttachmentDeleteParams{GroupID: group.ID, AttachmentID: rec.ID, Path: rec.Path},
		&result, 15*time.Second); err != nil {
		return err
	}
	if _, err := g.s.store.deleteStagedBotGroupAttachment(ctx, group.ID, rec.ID); err != nil {
		return err
	}
	return nil
}

func validHostGroupAttachmentPath(attachmentID, value string) bool {
	prefix := ".icode/attachments/" + attachmentID + "-"
	if !strings.HasPrefix(value, prefix) {
		return false
	}
	suffix := strings.TrimPrefix(value, prefix)
	if suffix == "" || suffix == "." || suffix == ".." || len(suffix) > 96 {
		return false
	}
	return !strings.ContainsAny(suffix, `/\`)
}

func (g *botGroupService) validatePostAttachments(ctx context.Context, groupID string, attachmentIDs []string) error {
	if len(attachmentIDs) > groupMaxPostAttachments {
		return protocol.Errorf(protocol.ErrInvalidRequest,
			fmt.Sprintf("a post can include at most %d images", groupMaxPostAttachments))
	}
	seen := make(map[string]bool, len(attachmentIDs))
	for _, attachmentID := range attachmentIDs {
		attachmentID = strings.TrimSpace(attachmentID)
		if !groupAttachmentIDPattern.MatchString(attachmentID) {
			return protocol.Errorf(protocol.ErrInvalidRequest, "invalid attachment id")
		}
		if seen[attachmentID] {
			return protocol.Errorf(protocol.ErrInvalidRequest, "duplicate attachment")
		}
		seen[attachmentID] = true
		rec, err := g.s.store.getBotGroupAttachment(ctx, groupID, attachmentID)
		if errors.Is(err, ErrNotFound) || (err == nil && (rec.State != "staged" || rec.GroupID != groupID)) {
			return protocol.Errorf(protocol.ErrInvalidRequest, "attachment is not available")
		}
		if err != nil {
			return err
		}
	}
	return nil
}
