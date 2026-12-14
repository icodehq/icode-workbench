package session

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

const (
	maxChatAttachmentBytes     = 3 << 20
	maxStagedChatAttachments   = 8
	maxChatAttachmentNameBytes = 96
)

var allowedChatAttachmentMimes = map[string]bool{
	"image/png":  true,
	"image/jpeg": true,
	"image/webp": true,
	"image/gif":  true,
}

// UploadChatAttachment stages one image for a chat prompt.
func (s *Service) UploadChatAttachment(ctx context.Context, sessionID, name, mime string, data []byte) (hostdata.ChatAttachment, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return hostdata.ChatAttachment{}, err
	}
	info, ok := s.chatAdapter(rec.Harness)
	if !ok || !info.Images {
		return hostdata.ChatAttachment{}, fmt.Errorf("%w: %s does not accept image attachments", ErrChatAttachmentUnsupported, rec.Harness)
	}
	if len(data) == 0 {
		return hostdata.ChatAttachment{}, fmt.Errorf("%w: attachment is empty", ErrChatAttachmentInvalid)
	}
	if len(data) > maxChatAttachmentBytes {
		return hostdata.ChatAttachment{}, fmt.Errorf("%w: attachment exceeds %d bytes", ErrChatAttachmentInvalid, maxChatAttachmentBytes)
	}
	mime = strings.ToLower(strings.TrimSpace(strings.Split(mime, ";")[0]))
	if !allowedChatAttachmentMimes[mime] {
		return hostdata.ChatAttachment{}, fmt.Errorf("%w: unsupported media type", ErrChatAttachmentInvalid)
	}
	safeName := safeAttachmentName(name)
	store, err := s.mustStore()
	if err != nil {
		return hostdata.ChatAttachment{}, err
	}
	staged, err := store.Chat().StagedAttachments(ctx, sessionID)
	if err != nil {
		return hostdata.ChatAttachment{}, err
	}
	if len(staged) >= maxStagedChatAttachments {
		return hostdata.ChatAttachment{}, fmt.Errorf("%w: too many staged attachments", ErrChatAttachmentInvalid)
	}
	attachmentID := s.opts.NewID("att_")
	if err := validateGeneratedID("att_", attachmentID); err != nil {
		return hostdata.ChatAttachment{}, err
	}
	dir := filepath.Join(s.opts.DataDir, "chat-attachments", sessionID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return hostdata.ChatAttachment{}, err
	}
	path := filepath.Join(dir, attachmentID+"-"+safeName)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return hostdata.ChatAttachment{}, err
	}
	attachment := hostdata.ChatAttachment{
		AttachmentID: attachmentID, SessionID: sessionID, Name: safeName, Mime: mime,
		Size: int64(len(data)), Path: path, State: "staged", CreatedAt: s.now(),
	}
	if err := store.Chat().InsertAttachment(ctx, attachment); err != nil {
		_ = os.Remove(path)
		return hostdata.ChatAttachment{}, err
	}
	return attachment, nil
}

// ChatAttachments lists staged image attachments for a chat.
func (s *Service) ChatAttachments(ctx context.Context, sessionID string) ([]hostdata.ChatAttachment, error) {
	if _, err := s.liveChat(ctx, sessionID); err != nil {
		return nil, err
	}
	store, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	return store.Chat().StagedAttachments(ctx, sessionID)
}

// ReadChatAttachment returns one attachment's bytes for a composer thumbnail.
// It deliberately skips the live-session check: a thumbnail must keep working
// while the session is starting, stopped, or restarting.
func (s *Service) ReadChatAttachment(ctx context.Context, sessionID, attachmentID string) (hostdata.ChatAttachment, []byte, error) {
	store, err := s.mustStore()
	if err != nil {
		return hostdata.ChatAttachment{}, nil, err
	}
	attachment, err := store.Chat().GetAttachment(ctx, sessionID, attachmentID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return hostdata.ChatAttachment{}, nil, ErrChatAttachmentNotFound
		}
		return hostdata.ChatAttachment{}, nil, err
	}
	if !allowedChatAttachmentMimes[attachment.Mime] || attachment.Size > maxChatAttachmentBytes {
		return hostdata.ChatAttachment{}, nil, fmt.Errorf("%w: attachment cannot be previewed", ErrChatAttachmentUnsupported)
	}
	data, err := os.ReadFile(attachment.Path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return hostdata.ChatAttachment{}, nil, ErrChatAttachmentNotFound
		}
		return hostdata.ChatAttachment{}, nil, err
	}
	return attachment, data, nil
}

// DeleteChatAttachment removes a staged attachment.
func (s *Service) DeleteChatAttachment(ctx context.Context, sessionID, attachmentID string) error {
	if _, err := s.liveChat(ctx, sessionID); err != nil {
		return err
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	attachment, err := store.Chat().GetAttachment(ctx, sessionID, attachmentID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrChatAttachmentNotFound
		}
		return err
	}
	if err := store.Chat().DeleteAttachment(ctx, sessionID, attachmentID); err != nil {
		return err
	}
	_ = os.Remove(attachment.Path)
	return nil
}

func (s *Service) resolveChatAttachments(ctx context.Context, sessionID string, attachmentIDs []string) ([]string, error) {
	records, err := s.resolveChatAttachmentRecords(ctx, sessionID, attachmentIDs)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(records))
	for _, record := range records {
		out = append(out, record.Path)
	}
	return out, nil
}

func (s *Service) resolveChatAttachmentRecords(ctx context.Context, sessionID string, attachmentIDs []string) ([]hostdata.ChatAttachment, error) {
	if len(attachmentIDs) == 0 {
		return nil, nil
	}
	store, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	out := make([]hostdata.ChatAttachment, 0, len(attachmentIDs))
	for _, attachmentID := range attachmentIDs {
		if !attachmentIDPattern.MatchString(attachmentID) {
			return nil, fmt.Errorf("%w: invalid attachment id", ErrChatAttachmentInvalid)
		}
		attachment, err := store.Chat().GetAttachment(ctx, sessionID, attachmentID)
		if err != nil {
			if errors.Is(err, hostdata.ErrNotFound) {
				return nil, ErrChatAttachmentNotFound
			}
			return nil, err
		}
		if attachment.State != "staged" && attachment.State != "queued" {
			return nil, fmt.Errorf("%w: attachment was already sent", ErrChatAttachmentInvalid)
		}
		out = append(out, attachment)
	}
	return out, nil
}

func (s *Service) removeChatAttachments(sessionID string) {
	if s.opts.DataDir == "" || !sessionIDPattern.MatchString(sessionID) {
		return
	}
	_ = os.RemoveAll(filepath.Join(s.opts.DataDir, "chat-attachments", sessionID))
}

func safeAttachmentName(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "." || base == string(filepath.Separator) || base == "" {
		base = "attachment"
	}
	var builder strings.Builder
	for _, r := range base {
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r), r == '.', r == '-', r == '_':
			builder.WriteRune(r)
		default:
			builder.WriteByte('_')
		}
		if builder.Len() >= maxChatAttachmentNameBytes {
			break
		}
	}
	out := builder.String()
	if out == "" || out == "." || out == ".." {
		return "attachment"
	}
	return out
}
