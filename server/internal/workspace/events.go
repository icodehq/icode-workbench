package workspace

import (
	"sync"
	"time"
)

// EventKind identifies a workspace change.
type EventKind uint8

const (
	EventRepoChanged EventKind = iota
	EventRepoRemoved
	EventWorktreeChanged
	EventWorktreeRemoved
	EventLagged
)

// Event is a workspace change notification. Snapshots are fetched by the
// consumer so it sees the current availability and lock state.
type Event struct {
	Kind       EventKind
	RepoID     string
	WorktreeID string
	RemovedID  string
	Dropped    int64
	At         time.Time
}

// Subscription receives workspace events. Close is idempotent.
type Subscription struct {
	Events <-chan Event

	hub  *eventHub
	id   uint64
	once sync.Once
}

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
			lag := Event{Kind: EventLagged, Dropped: sub.dropped, At: event.At}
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

func (s *Service) Subscribe(buffer int) *Subscription {
	return s.events.subscribe(buffer)
}

func (s *Service) publishRepoChanged(repoID string) {
	s.events.publish(Event{Kind: EventRepoChanged, RepoID: repoID, At: s.now()})
}

func (s *Service) publishRepoRemoved(repoID string) {
	s.events.publish(Event{Kind: EventRepoRemoved, RemovedID: repoID, At: s.now()})
}

func (s *Service) publishWorktreeChanged(worktreeID string) {
	s.events.publish(Event{Kind: EventWorktreeChanged, WorktreeID: worktreeID, At: s.now()})
}

func (s *Service) publishWorktreeRemoved(worktreeID string) {
	s.events.publish(Event{Kind: EventWorktreeRemoved, RemovedID: worktreeID, At: s.now()})
}
