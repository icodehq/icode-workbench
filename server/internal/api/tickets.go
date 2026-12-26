package api

import (
	"fmt"
	"sync"
	"time"
)

type wsTicket struct {
	purpose    string
	hostID     string
	sessionID  string
	worktreeID string
	expires    time.Time
}

type ticketStore struct {
	mu      sync.Mutex
	now     func() time.Time
	ttl     time.Duration
	tickets map[string]wsTicket
}

func newTicketStore(now func() time.Time, ttl time.Duration) *ticketStore {
	if ttl <= 0 {
		ttl = 30 * time.Second
	}
	return &ticketStore{now: now, ttl: ttl, tickets: make(map[string]wsTicket)}
}

func (t *ticketStore) Issue(purpose, hostID, sessionID, worktreeID string) (string, time.Time, error) {
	switch purpose {
	case "events", "repo":
		if sessionID != "" || worktreeID != "" {
			return "", time.Time{}, fmt.Errorf("api: %s tickets do not name a session or worktree", purpose)
		}
	case "group-events":
		if sessionID != "" || worktreeID != "" || hostID != "" {
			return "", time.Time{}, fmt.Errorf("api: group-events tickets do not name a host, session, or worktree")
		}
	case "terminal":
		if sessionID == "" {
			return "", time.Time{}, fmt.Errorf("api: terminal tickets need a session")
		}
	case "files":
		if worktreeID == "" || sessionID != "" {
			return "", time.Time{}, fmt.Errorf("api: files tickets need a worktree and no session")
		}
	default:
		return "", time.Time{}, fmt.Errorf("api: unknown ticket purpose")
	}
	token := "ws_" + randomHex(32)
	expires := t.now().Add(t.ttl)
	t.mu.Lock()
	for key, ticket := range t.tickets {
		if t.now().After(ticket.expires) {
			delete(t.tickets, key)
		}
	}
	t.tickets[token] = wsTicket{
		purpose: purpose, hostID: hostID, sessionID: sessionID,
		worktreeID: worktreeID, expires: expires,
	}
	t.mu.Unlock()
	return token, expires, nil
}

func (t *ticketStore) Consume(token, purpose, hostID, sessionID, worktreeID string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	ticket, ok := t.tickets[token]
	if !ok {
		return false
	}
	delete(t.tickets, token)
	if t.now().After(ticket.expires) {
		return false
	}
	return ticket.purpose == purpose && ticket.hostID == hostID &&
		ticket.sessionID == sessionID && ticket.worktreeID == worktreeID
}
