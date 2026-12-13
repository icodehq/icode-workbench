package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// ErrChatQueueNotFound reports a queue item that is no longer waiting.
var ErrChatQueueNotFound = errors.New("session: chat queue item not found")

type queueEventItem struct {
	QueueID     string    `json:"queueId"`
	Position    int64     `json:"position"`
	Text        string    `json:"text"`
	Attachments []string  `json:"attachments,omitempty"`
	Author      string    `json:"author"`
	CreatedAt   time.Time `json:"createdAt"`
}

func chatText(text string) (string, error) {
	return chatPromptText(text, false)
}

func chatPromptText(text string, hasAttachments bool) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" && !hasAttachments {
		return "", fmt.Errorf("%w: prompt text is empty", ErrInvalidRequest)
	}
	if len(text) > maxChatPayloadBytes {
		return "", fmt.Errorf("%w: prompt is too large", ErrInvalidRequest)
	}
	return text, nil
}

func (s *Service) liveChat(ctx context.Context, sessionID string) (hostdata.Session, error) {
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return hostdata.Session{}, ErrSessionNotFound
		}
		return hostdata.Session{}, err
	}
	if rec.Kind != KindChat {
		return hostdata.Session{}, ErrNotChatSession
	}
	if rec.State != StateLive {
		return hostdata.Session{}, ErrSessionNotLive
	}
	return rec, nil
}

// QueueChat appends a prompt without attachments.
func (s *Service) QueueChat(ctx context.Context, sessionID, text, author string) (string, error) {
	return s.QueueChatWithAttachments(ctx, sessionID, text, author, nil)
}

// QueueChatWithAttachments appends a prompt to a live chat's host-owned queue.
func (s *Service) QueueChatWithAttachments(ctx context.Context, sessionID, text, author string, attachments []string) (string, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return "", err
	}
	text, err = chatPromptText(text, len(attachments) > 0)
	if err != nil {
		return "", err
	}
	if _, err := s.resolveChatAttachments(ctx, sessionID, attachments); err != nil {
		return "", err
	}
	queueID := s.opts.NewID("que_")
	if err := validateGeneratedID("que_", queueID); err != nil {
		return "", err
	}
	store, err := s.mustStore()
	if err != nil {
		return "", err
	}
	item, err := store.Chat().EnqueueQueuedPrompt(ctx, hostdata.ChatQueueItem{
		QueueID: queueID, SessionID: sessionID, Text: text, Attachments: attachments, Author: author,
		CreatedAt: s.now(), UpdatedAt: s.now(),
	})
	if err != nil {
		return "", err
	}
	if err := store.Chat().MarkAttachmentsQueued(ctx, sessionID, attachments); err != nil {
		return "", err
	}
	s.publishQueue(ctx, rec)
	return item.QueueID, nil
}

// QueuedChat returns the waiting prompts for one chat.
func (s *Service) QueuedChat(ctx context.Context, sessionID string) ([]hostdata.ChatQueueItem, error) {
	if _, err := s.liveChat(ctx, sessionID); err != nil {
		return nil, err
	}
	store, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	return store.Chat().QueuedPrompts(ctx, sessionID)
}

// UpdateQueuedChat edits one waiting prompt.
func (s *Service) UpdateQueuedChat(ctx context.Context, sessionID, queueID, text string) error {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return err
	}
	text, err = chatText(text)
	if err != nil {
		return err
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	if err := store.Chat().UpdateQueuedPrompt(ctx, sessionID, queueID, text, s.now()); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrChatQueueNotFound
		}
		return err
	}
	s.publishQueue(ctx, rec)
	return nil
}

// DeleteQueuedChat removes one waiting prompt.
func (s *Service) DeleteQueuedChat(ctx context.Context, sessionID, queueID string) error {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return err
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	item, err := store.Chat().GetQueuedPrompt(ctx, sessionID, queueID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrChatQueueNotFound
		}
		return err
	}
	if err := store.Chat().DeleteQueuedPrompt(ctx, sessionID, queueID); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrChatQueueNotFound
		}
		return err
	}
	_ = store.Chat().MarkAttachmentsStaged(ctx, sessionID, item.Attachments)
	s.publishQueue(ctx, rec)
	return nil
}

// SteerChat injects a message into the active turn when the adapter supports it.
func (s *Service) SteerChat(ctx context.Context, sessionID, text string) error {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return err
	}
	text, err = chatText(text)
	if err != nil {
		return err
	}
	info, ok := s.chatAdapter(rec.Harness)
	if !ok || !info.Steer {
		return fmt.Errorf("%w: %s does not support steering", ErrUnsupportedPermissionMode, rec.Harness)
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != rec.IncarnationID || rt.chat == nil {
		return ErrChatTurnNotActive
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	turn, active, err := store.Chat().ActiveTurn(ctx, sessionID)
	if err != nil {
		return err
	}
	if !active {
		return ErrChatTurnNotActive
	}
	if err := rt.chat.Steer(ctx, turn.TurnID, text); err != nil {
		return err
	}
	s.applyChatActivity(sessionID, rec.IncarnationID, rec.Harness,
		activity.TerminalWorking, nil, nil, nil, false, nil)
	return nil
}

// SteerQueuedChat moves a waiting prompt into the active turn and removes it.
func (s *Service) SteerQueuedChat(ctx context.Context, sessionID, queueID string) error {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return err
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	item, err := store.Chat().GetQueuedPrompt(ctx, sessionID, queueID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrChatQueueNotFound
		}
		return err
	}
	if len(item.Attachments) > 0 {
		return fmt.Errorf("%w: steering does not accept attachments", ErrChatAttachmentInvalid)
	}
	if err := s.SteerChat(ctx, sessionID, item.Text); err != nil {
		return err
	}
	if err := store.Chat().DeleteQueuedPrompt(ctx, sessionID, queueID); err != nil {
		return err
	}
	s.publishQueue(ctx, rec)
	return nil
}

func (s *Service) dispatchQueuedChat(sessionID, incarnationID string) {
	ctx := context.Background()
	store, err := s.mustStore()
	if err != nil {
		return
	}
	rec, err := store.Sessions().Get(ctx, sessionID)
	if err != nil || rec.State != StateLive || rec.IncarnationID != incarnationID || rec.Kind != KindChat {
		return
	}
	item, ok, err := store.Chat().NextQueuedPrompt(ctx, sessionID)
	if err != nil || !ok {
		return
	}
	if err := store.Chat().MarkQueuedPromptSubmitted(ctx, sessionID, item.QueueID, s.now()); err != nil {
		return
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != incarnationID || rt.chat == nil {
		_ = store.Chat().MarkAttachmentsStaged(ctx, sessionID, item.Attachments)
		s.publishQueue(ctx, rec)
		return
	}
	if _, err := s.startChatTurn(ctx, rec, rt, item.Text, item.Attachments); err != nil {
		_ = store.Chat().MarkAttachmentsStaged(ctx, sessionID, item.Attachments)
	}
	s.publishQueue(ctx, rec)
}

func (s *Service) publishQueue(ctx context.Context, rec hostdata.Session) {
	store, err := s.mustStore()
	if err != nil {
		return
	}
	items, err := store.Chat().QueuedPrompts(ctx, rec.ID)
	if err != nil {
		return
	}
	payload := make([]queueEventItem, 0, len(items))
	for _, item := range items {
		payload = append(payload, queueEventItem{
			QueueID: item.QueueID, Position: item.Position, Text: item.Text,
			Attachments: item.Attachments, Author: item.Author, CreatedAt: item.CreatedAt,
		})
	}
	data, err := json.Marshal(map[string]any{"queue": payload})
	if err != nil {
		return
	}
	s.publishChatEvent(rec.ID, rec.IncarnationID, ChatEvent{Type: "queue.updated", Data: data}, 0)
}
