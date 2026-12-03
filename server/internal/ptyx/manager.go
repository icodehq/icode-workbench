package ptyx

import (
	"errors"
	"sort"
	"strings"
	"sync"
)

const (
	defaultMaxSessions     = 64
	defaultScrollbackBytes = 2 << 20
	defaultSubscriberQueue = 64
	maxSessionIDLength     = 128
)

// ManagerOptions configures a Manager. Zero values select the defaults.
// SubscriberQueue is measured in events; the effective minimum is 2 so a lag
// notice and the data after it can both be pending.
type ManagerOptions struct {
	Spawner         Spawner
	MaxSessions     int
	ScrollbackBytes int
	SubscriberQueue int
}

// Manager owns a set of sessions keyed by caller-provided ID.
type Manager struct {
	opts ManagerOptions

	mu       sync.Mutex
	closed   bool
	sessions map[string]*Session
}

// NewManager returns a manager using the local PTY spawner and default limits.
func NewManager(opts ManagerOptions) *Manager {
	if opts.Spawner == nil {
		opts.Spawner = SpawnerFunc(startLocal)
	}
	if opts.MaxSessions <= 0 {
		opts.MaxSessions = defaultMaxSessions
	}
	if opts.ScrollbackBytes <= 0 {
		opts.ScrollbackBytes = defaultScrollbackBytes
	}
	if opts.SubscriberQueue <= 0 {
		opts.SubscriberQueue = defaultSubscriberQueue
	}
	// A lag notice and the data that follows it must both fit; a one-slot
	// queue would spend every slot on lag notices and starve the data.
	if opts.SubscriberQueue < 2 {
		opts.SubscriberQueue = 2
	}
	return &Manager{opts: opts, sessions: make(map[string]*Session)}
}

// Create starts a session. It holds the manager lock across spawn and
// insertion so duplicate IDs and the session cap are deterministic. At the cap
// an exited session is evicted after the new child starts; if none is
// evictable Create returns ErrSessionLimit. The victim is closed outside the
// lock.
func (m *Manager) Create(spec Spec) (*Session, error) {
	cfg, scrollback, err := validateSpec(spec)
	if err != nil {
		return nil, err
	}
	if scrollback == 0 {
		scrollback = m.opts.ScrollbackBytes
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, ErrManagerClosed
	}
	if _, exists := m.sessions[spec.ID]; exists {
		m.mu.Unlock()
		return nil, ErrSessionExists
	}
	var victim *Session
	if len(m.sessions) >= m.opts.MaxSessions {
		victim = m.evictableLocked()
		if victim == nil {
			m.mu.Unlock()
			return nil, ErrSessionLimit
		}
	}

	proc, err := m.opts.Spawner.Start(cfg)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	session := newSession(spec.ID, proc, cfg.Cols, cfg.Rows, scrollback, m.opts.SubscriberQueue, spec.Observer)
	if victim != nil {
		delete(m.sessions, victim.id)
	}
	m.sessions[spec.ID] = session
	m.mu.Unlock()

	if victim != nil {
		_ = victim.Close()
	}
	return session, nil
}

// evictableLocked returns an exited session, or nil. The caller holds m.mu.
func (m *Manager) evictableLocked() *Session {
	for _, session := range m.sessions {
		if session.State() == StateExited {
			return session
		}
	}
	return nil
}

// Get returns a session, including one that has exited but not been removed.
func (m *Manager) Get(id string) (*Session, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	session, ok := m.sessions[id]
	return session, ok
}

// Remove deletes a session and closes it. The close happens outside the
// manager lock so a slow teardown does not block other operations.
func (m *Manager) Remove(id string) error {
	m.mu.Lock()
	session, ok := m.sessions[id]
	if ok {
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	if !ok {
		return ErrSessionNotFound
	}
	return session.Close()
}

// List returns a point-in-time summary sorted by ID.
func (m *Manager) List() []SessionInfo {
	m.mu.Lock()
	sessions := make([]*Session, 0, len(m.sessions))
	for _, session := range m.sessions {
		sessions = append(sessions, session)
	}
	m.mu.Unlock()

	infos := make([]SessionInfo, 0, len(sessions))
	for _, session := range sessions {
		infos = append(infos, session.info())
	}
	sort.Slice(infos, func(i, j int) bool { return infos[i].ID < infos[j].ID })
	return infos
}

// Close stops every session in parallel and marks the manager closed. It is
// idempotent.
func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	sessions := make([]*Session, 0, len(m.sessions))
	for _, session := range m.sessions {
		sessions = append(sessions, session)
	}
	m.sessions = make(map[string]*Session)
	m.mu.Unlock()

	errs := make(chan error, len(sessions))
	var wg sync.WaitGroup
	for _, session := range sessions {
		wg.Add(1)
		go func(session *Session) {
			defer wg.Done()
			if err := session.Close(); err != nil {
				errs <- err
			}
		}(session)
	}
	wg.Wait()
	close(errs)

	var joined []error
	for err := range errs {
		joined = append(joined, err)
	}
	return errors.Join(joined...)
}

func validateSpec(spec Spec) (Config, int, error) {
	if spec.ID == "" {
		return Config{}, 0, invalidConfig("ID", "must not be empty")
	}
	if len(spec.ID) > maxSessionIDLength {
		return Config{}, 0, invalidConfig("ID", "must be at most 128 bytes")
	}
	if strings.IndexByte(spec.ID, 0) >= 0 {
		return Config{}, 0, invalidConfig("ID", "must not contain NUL")
	}
	if spec.ScrollbackBytes < 0 {
		return Config{}, 0, invalidConfig("ScrollbackBytes", "must not be negative")
	}
	cfg, err := normalizeConfig(Config{
		Argv: spec.Argv,
		Dir:  spec.Dir,
		Env:  spec.Env,
		Cols: spec.Cols,
		Rows: spec.Rows,
	})
	if err != nil {
		return Config{}, 0, err
	}
	return cfg, spec.ScrollbackBytes, nil
}
