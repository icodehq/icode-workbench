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

const (
	groupMaxPostAttachments     = 8
	maxGroupAttachmentNameBytes = 96
	groupAttachmentStagedTTL    = 30 * time.Minute
)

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
	now := g.now().UTC()
	g.cleanupExpiredGroupAttachmentsLocked(ctx, group, now)
	staged, err := g.s.store.countStagedBotGroupAttachmentsAfter(ctx, group.ID, expiredGroupAttachmentCutoff(now))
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
	validResult := groupAttachmentIDPattern.MatchString(result.AttachmentID) &&
		validHostGroupAttachmentName(result.Name) &&
		validHostGroupAttachmentPath(result.AttachmentID, result.Path) &&
		strings.HasSuffix(result.Path, "-"+result.Name)
	if !validResult {
		if result.Path != "" {
			_ = g.callHost(ctx, group.HostID, protocol.MethodGroupAttachmentDelete,
				protocol.GroupAttachmentDeleteParams{GroupID: group.ID, AttachmentID: result.AttachmentID, Path: result.Path},
				nil, 15*time.Second)
		}
		return BotGroupAttachmentUpload{}, protocol.Errorf(protocol.ErrInternal, "host returned an invalid attachment")
	}
	if imagex.NormalizeMIME(result.Mime) == "" {
		result.Mime = normalizedMime
	}
	if result.Size <= 0 {
		result.Size = int64(len(data))
	}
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

func validHostGroupAttachmentName(name string) bool {
	if name == "" || name == "." || name == ".." || len(name) > maxGroupAttachmentNameBytes {
		return false
	}
	for index := 0; index < len(name); index++ {
		ch := name[index]
		if ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' ||
			ch == '.' || ch == '-' || ch == '_' {
			continue
		}
		return false
	}
	return imagex.IsRaster(imagex.KindForPath(name))
}

func validHostGroupAttachmentPath(attachmentID, value string) bool {
	prefix := ".icode/attachments/" + attachmentID + "-"
	if !strings.HasPrefix(value, prefix) {
		return false
	}
	return validHostGroupAttachmentName(strings.TrimPrefix(value, prefix))
}

func expiredGroupAttachmentCutoff(now time.Time) time.Time {
	return now.Add(-groupAttachmentStagedTTL)
}

// cleanupExpiredGroupAttachmentsLocked removes staged rows older than the TTL
// after their host file is deleted. Rows whose host delete fails stay for the
// next attempt; callers still treat them as expired when sending.
func (g *botGroupService) cleanupExpiredGroupAttachmentsLocked(ctx context.Context, group BotGroup, now time.Time) {
	staged, err := g.s.store.listStagedBotGroupAttachments(ctx, group.ID)
	if err != nil {
		return
	}
	if !g.s.hosts.IsOnline(group.HostID) {
		return
	}
	cutoff := expiredGroupAttachmentCutoff(now)
	for _, attachment := range staged {
		if attachment.CreatedAt.After(cutoff) {
			continue
		}
		var result protocol.GroupAttachmentDeleteResult
		if err := g.callHost(ctx, group.HostID, protocol.MethodGroupAttachmentDelete,
			protocol.GroupAttachmentDeleteParams{
				GroupID: group.ID, AttachmentID: attachment.ID, Path: attachment.Path,
			}, &result, 15*time.Second); err != nil {
			continue
		}
		_, _ = g.s.store.deleteStagedBotGroupAttachment(ctx, group.ID, attachment.ID)
	}
}

func (g *botGroupService) validatePostAttachments(
	ctx context.Context, groupID string, attachmentIDs []string, now time.Time,
) error {
	if len(attachmentIDs) > groupMaxPostAttachments {
		return protocol.Errorf(protocol.ErrInvalidRequest,
			fmt.Sprintf("a post can include at most %d images", groupMaxPostAttachments))
	}
	cutoff := expiredGroupAttachmentCutoff(now)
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
		if errors.Is(err, ErrNotFound) || (err == nil && (rec.State != "staged" ||
			rec.GroupID != groupID || !rec.CreatedAt.After(cutoff))) {
			return protocol.Errorf(protocol.ErrInvalidRequest, "attachment is not available")
		}
		if err != nil {
			return err
		}
	}
	return nil
}
