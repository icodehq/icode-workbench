package session

import (
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
)

// EventKind identifies a session event.
type EventKind uint8

const (
	EventStateChanged EventKind = iota
	EventActivityChanged
	EventChat
	EventRemoved
	EventLagged
)

// Event is one session-state or activity notification.
type Event struct {
	Kind          EventKind
	SessionID     string
	IncarnationID string
	State         State
	ExitCode      *int
	Error         *SessionError
	Activity      *activity.Summary
	Chat          *ChatEvent
	Ordinal       int64
	Dropped       int64
	At            time.Time
}

// Subscription receives session events. Close is idempotent.
type Subscription struct {
	Events <-chan Event

	hub  *eventHub
	id   uint64
	once sync.Once
}

// Close stops the subscription and closes Events.
func (s *Subscription) Close() {
	if s == nil {
		return
	}
	s.once.Do(func() {
		if s.hub != nil {
			s.hub.unsubscribe(s.id)
		}
	})
}

type eventSubscriber struct {
	ch      chan Event
	dropped int64
	closed  bool
}

type eventHub struct {
	mu     sync.Mutex
	subs   map[uint64]*eventSubscriber
	nextID uint64
	closed bool
}

func newEventHub() *eventHub {
	return &eventHub{subs: make(map[uint64]*eventSubscriber)}
}

func (h *eventHub) subscribe(buffer int) *Subscription {
	if buffer <= 0 {
		buffer = 64
	}
	if buffer < 2 {
		buffer = 2
	}
	ch := make(chan Event, buffer)
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		close(ch)
		return &Subscription{Events: ch, hub: h}
	}
	h.nextID++
	id := h.nextID
	h.subs[id] = &eventSubscriber{ch: ch}
	h.mu.Unlock()
	return &Subscription{Events: ch, hub: h, id: id}
}

func (h *eventHub) unsubscribe(id uint64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	sub := h.subs[id]
	if sub == nil {
		return
	}
	delete(h.subs, id)
	if !sub.closed {
		sub.closed = true
		close(sub.ch)
	}
}

func (h *eventHub) close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	h.closed = true
	for id, sub := range h.subs {
		delete(h.subs, id)
		if !sub.closed {
			sub.closed = true
			close(sub.ch)
		}
	}
}

func (h *eventHub) publish(event Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, sub := range h.subs {
		if sub.closed {
			continue
		}
		if sub.dropped > 0 {
			lag := Event{
				Kind:      EventLagged,
				SessionID: event.SessionID,
				Dropped:   sub.dropped,
				At:        event.At,
			}
			select {
			case sub.ch <- lag:
				sub.dropped = 0
			default:
				sub.dropped++
				continue
			}
		}
		select {
		case sub.ch <- event:
		default:
			sub.dropped++
		}
	}
}
