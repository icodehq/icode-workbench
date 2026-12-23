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

type queueEventPause struct {
	Reason string    `json:"reason"`
	At     time.Time `json:"at"`
}

// PromptOutcome is the host's decision for a chat send: start a turn now, or
// hold the prompt in the queue because a turn is already running.
type PromptOutcome struct {
	TurnID  string
	QueueID string
	Queued  bool
}

// ChatQueueState is the waiting queue plus why it is currently holding.
type ChatQueueState struct {
	Items       []hostdata.ChatQueueItem
	PauseReason string
	PausedAt    *time.Time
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
// Queueing is an explicit hold: the prompt stays waiting until a running turn
// finishes normally or the user sends/resumes it. Product sends use
// SendChatPrompt with queue-if-active so the host makes that decision.
func (s *Service) QueueChatWithAttachments(ctx context.Context, sessionID, text, author string, attachments []string) (string, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return "", err
	}
	text, err = chatPromptText(text, len(attachments) > 0)
	if err != nil {
		return "", err
	}
	return s.enqueueChatPrompt(ctx, rec, text, attachments, author)
}

// enqueueChatPrompt stores one waiting prompt and publishes the queue.
func (s *Service) enqueueChatPrompt(
	ctx context.Context,
	rec hostdata.Session,
	text string,
	attachments []string,
	author string,
) (string, error) {
	if _, err := s.resolveChatAttachments(ctx, rec.ID, attachments); err != nil {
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
		QueueID: queueID, SessionID: rec.ID, Text: text, Attachments: attachments, Author: author,
		CreatedAt: s.now(), UpdatedAt: s.now(),
	})
	if err != nil {
		return "", err
	}
	if err := store.Chat().MarkAttachmentsQueued(ctx, rec.ID, attachments); err != nil {
		return "", err
	}
	s.publishQueue(ctx, rec)
	return item.QueueID, nil
}

// SendChatPrompt sends one prompt. With queueIfActive the host decides: a
// running turn holds the prompt in the queue, an idle session starts it now.
// A direct send (queueIfActive false) refuses to start a second turn.
func (s *Service) SendChatPrompt(
	ctx context.Context,
	sessionID, text string,
	attachments []string,
	queueIfActive bool,
) (PromptOutcome, error) {
	return s.sendChatPrompt(ctx, sessionID, text, attachments, queueIfActive, "", "")
}

func (s *Service) sendChatPrompt(
	ctx context.Context,
	sessionID, text string,
	attachments []string,
	queueIfActive bool,
	origin, originRef string,
) (PromptOutcome, error) {
	if ctx == nil {
		return PromptOutcome{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return PromptOutcome{}, err
	}
	text, err = chatPromptText(text, len(attachments) > 0)
	if err != nil {
		return PromptOutcome{}, err
	}
	// Serialize the queue-or-send decision with turn ends, Stop, and Resume.
	lock := s.lockFor(sessionID)
	lock.Lock()
	defer lock.Unlock()
	rec, err = s.liveChat(ctx, sessionID)
	if err != nil {
		return PromptOutcome{}, err
	}
	store, err := s.mustStore()
	if err != nil {
		return PromptOutcome{}, err
	}
	if _, active, err := store.Chat().ActiveTurn(ctx, sessionID); err != nil {
		return PromptOutcome{}, err
	} else if active {
		if !queueIfActive {
			return PromptOutcome{}, ErrChatTurnActive
		}
		queueID, err := s.enqueueChatPrompt(ctx, rec, text, attachments, "")
		if err != nil {
			return PromptOutcome{}, err
		}
		return PromptOutcome{QueueID: queueID, Queued: true}, nil
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != rec.IncarnationID || rt.chat == nil {
		return PromptOutcome{}, ErrChatUnavailable
	}
	turnID, err := s.startChatTurn(ctx, rec, rt, text, attachments, origin, originRef)
	if err != nil {
		return PromptOutcome{}, err
	}
	// An accepted turn lifts a paused queue; its completion continues the queue.
	_ = store.Chat().ClearQueuePause(ctx, sessionID)
	s.publishQueue(ctx, rec)
	return PromptOutcome{TurnID: turnID}, nil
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

// ChatQueueState returns the waiting prompts and the current pause, if any.
func (s *Service) ChatQueueState(ctx context.Context, sessionID string) (ChatQueueState, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return ChatQueueState{}, err
	}
	store, err := s.mustStore()
	if err != nil {
		return ChatQueueState{}, err
	}
	items, err := store.Chat().QueuedPrompts(ctx, rec.ID)
	if err != nil {
		return ChatQueueState{}, err
	}
	reason, at, ok, err := store.Chat().QueuePause(ctx, rec.ID)
	if err != nil {
		return ChatQueueState{}, err
	}
	state := ChatQueueState{Items: items}
	if ok {
		state.PauseReason = reason
		state.PausedAt = &at
	}
	return state, nil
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

// SendQueuedChat starts one waiting prompt as its own turn now.
func (s *Service) SendQueuedChat(ctx context.Context, sessionID, queueID string) (string, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return "", err
	}
	lock := s.lockFor(sessionID)
	lock.Lock()
	defer lock.Unlock()
	rec, err = s.liveChat(ctx, sessionID)
	if err != nil {
		return "", err
	}
	store, err := s.mustStore()
	if err != nil {
		return "", err
	}
	if _, active, err := store.Chat().ActiveTurn(ctx, sessionID); err != nil {
		return "", err
	} else if active {
		return "", ErrChatTurnActive
	}
	item, err := store.Chat().GetQueuedPrompt(ctx, sessionID, queueID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return "", ErrChatQueueNotFound
		}
		return "", err
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != rec.IncarnationID || rt.chat == nil {
		return "", ErrChatUnavailable
	}
	if err := store.Chat().MarkQueuedPromptSubmitted(ctx, sessionID, queueID, s.now()); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return "", ErrChatQueueNotFound
		}
		return "", err
	}
	_ = store.Chat().ClearQueuePause(ctx, sessionID)
	turnID, err := s.startChatTurn(ctx, rec, rt, item.Text, item.Attachments, "", "")
	if err != nil {
		_ = store.Chat().RestoreSubmittedPrompt(ctx, sessionID, queueID, s.now())
		_ = store.Chat().SetQueuePause(ctx, sessionID, "failed", s.now())
		s.publishQueue(ctx, rec)
		return "", err
	}
	s.publishQueue(ctx, rec)
	return turnID, nil
}

// ResumeQueuedChat lifts a paused queue and dispatches its head when idle.
func (s *Service) ResumeQueuedChat(ctx context.Context, sessionID string) (bool, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return false, err
	}
	lock := s.lockFor(sessionID)
	lock.Lock()
	defer lock.Unlock()
	rec, err = s.liveChat(ctx, sessionID)
	if err != nil {
		return false, err
	}
	store, err := s.mustStore()
	if err != nil {
		return false, err
	}
	if err := store.Chat().ClearQueuePause(ctx, sessionID); err != nil {
		return false, err
	}
	s.publishQueue(ctx, rec)
	turnID, dispatched, err := s.dispatchNextQueued(ctx, sessionID, rec.IncarnationID)
	if err != nil {
		return false, err
	}
	return turnID != "" && dispatched, nil
}

func (s *Service) dispatchQueuedChat(sessionID, incarnationID string) {
	lock := s.lockFor(sessionID)
	lock.Lock()
	defer lock.Unlock()
	_, _, _ = s.dispatchNextQueued(context.Background(), sessionID, incarnationID)
}

// dispatchNextQueued starts the next waiting prompt when the session is live
// and idle, the queue is not paused, and the incarnation still matches.
func (s *Service) dispatchNextQueued(ctx context.Context, sessionID, incarnationID string) (string, bool, error) {
	store, err := s.mustStore()
	if err != nil {
		return "", false, err
	}
	rec, err := store.Sessions().Get(ctx, sessionID)
	if err != nil || rec.State != StateLive || rec.IncarnationID != incarnationID || rec.Kind != KindChat {
		return "", false, nil
	}
	if _, active, err := store.Chat().ActiveTurn(ctx, sessionID); err != nil {
		return "", false, err
	} else if active {
		return "", false, nil
	}
	if _, _, paused, err := store.Chat().QueuePause(ctx, sessionID); err != nil {
		return "", false, err
	} else if paused {
		return "", false, nil
	}
	item, ok, err := store.Chat().NextQueuedPrompt(ctx, sessionID)
	if err != nil || !ok {
		return "", false, err
	}
	if err := store.Chat().MarkQueuedPromptSubmitted(ctx, sessionID, item.QueueID, s.now()); err != nil {
		// Another dispatcher won the race; nothing to do.
		return "", false, nil
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != incarnationID || rt.chat == nil {
		s.holdFailedDispatch(ctx, sessionID, item)
		return "", false, nil
	}
	turnID, err := s.startChatTurn(ctx, rec, rt, item.Text, item.Attachments, "", "")
	if err != nil {
		s.holdFailedDispatch(ctx, sessionID, item)
		return "", false, err
	}
	s.publishQueue(ctx, rec)
	return turnID, true, nil
}

// holdFailedDispatch keeps the prompt instead of losing it: it returns to the
// queue with its attachments, and the queue pauses so it cannot retry in a
// tight loop.
func (s *Service) holdFailedDispatch(ctx context.Context, sessionID string, item hostdata.ChatQueueItem) {
	store, err := s.mustStore()
	if err != nil {
		return
	}
	_ = store.Chat().RestoreSubmittedPrompt(ctx, sessionID, item.QueueID, s.now())
	_ = store.Chat().SetQueuePause(ctx, sessionID, "failed", s.now())
	rec, err := store.Sessions().Get(ctx, sessionID)
	if err != nil {
		return
	}
	s.publishQueue(ctx, rec)
}

// holdQueueAfterTurn pauses the queue after a personal Stop or a failed turn.
func (s *Service) holdQueueAfterTurn(sessionID, incarnationID, reason string) {
	ctx := context.Background()
	lock := s.lockFor(sessionID)
	lock.Lock()
	defer lock.Unlock()
	store, err := s.mustStore()
	if err != nil {
		return
	}
	rec, err := store.Sessions().Get(ctx, sessionID)
	if err != nil || rec.State != StateLive || rec.IncarnationID != incarnationID || rec.Kind != KindChat {
		return
	}
	// A new turn accepted before this Stop settled lifts the pause; never hold
	// a queue that is already running again.
	if _, active, err := store.Chat().ActiveTurn(ctx, sessionID); err != nil || active {
		return
	}
	has, err := store.Chat().HasQueuedPrompts(ctx, sessionID)
	if err != nil || !has {
		return
	}
	_ = store.Chat().SetQueuePause(ctx, sessionID, reason, s.now())
	s.publishQueue(ctx, rec)
}

// holdQueueAfterRestart keeps a queue that survived a host restart paused until
// the user resumes it, so a crash cannot flush prompts on its own.
func (s *Service) holdQueueAfterRestart(sessionID, incarnationID string) {
	ctx := context.Background()
	lock := s.lockFor(sessionID)
	lock.Lock()
	defer lock.Unlock()
	store, err := s.mustStore()
	if err != nil {
		return
	}
	rec, err := store.Sessions().Get(ctx, sessionID)
	if err != nil || rec.State != StateLive || rec.IncarnationID != incarnationID || rec.Kind != KindChat {
		return
	}
	has, err := store.Chat().HasQueuedPrompts(ctx, sessionID)
	if err != nil || !has {
		return
	}
	if _, active, err := store.Chat().ActiveTurn(ctx, sessionID); err != nil || active {
		return
	}
	if _, _, paused, err := store.Chat().QueuePause(ctx, sessionID); err != nil || !paused {
		_ = store.Chat().SetQueuePause(ctx, sessionID, "restarted", s.now())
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
	body := map[string]any{"queue": payload}
	if reason, at, ok, err := store.Chat().QueuePause(ctx, rec.ID); err == nil && ok {
		body["pause"] = queueEventPause{Reason: reason, At: at}
	}
	data, err := json.Marshal(body)
	if err != nil {
		return
	}
	s.publishChatEvent(rec.ID, rec.IncarnationID, ChatEvent{Type: "queue.updated", Data: data}, 0)
}
