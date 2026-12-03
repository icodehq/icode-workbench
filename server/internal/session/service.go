package session

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

type sessionRuntime struct {
	mu             sync.Mutex
	pty            *ptyx.Session
	prepared       *activity.Prepared
	incarnationID  string
	harness        string
	resumeToken    string
	stopRequested  bool
	preparedClosed bool
	providerClean  func() error
	providerClosed bool
}

type Service struct {
	opts Options

	detector      HarnessDetector
	providerFiles ProviderFiles
	git           *gitx.Engine
	pty           *ptyx.Manager
	activity      *activity.Service
	events        *eventHub

	startMu  sync.Mutex
	mu       sync.Mutex
	store    *store
	started  bool
	closed   bool
	shutdown bool

	runtimes map[string]*sessionRuntime
	locks    map[string]*sync.Mutex
	warnings []string

	transitions        chan activity.Transition
	transitionStop     chan struct{}
	transitionDone     chan struct{}
	transitionsDropped atomic.Bool
}

// New validates options and constructs the service without opening the
// database or spawning processes. Call Start before using session operations.
func New(opts Options) (*Service, error) {
	if !filepath.IsAbs(opts.DataDir) || strings.IndexByte(opts.DataDir, 0) >= 0 {
		return nil, fmt.Errorf("%w: DataDir must be an absolute path", ErrInvalidRequest)
	}
	dataDir := filepath.Clean(opts.DataDir)
	if opts.DBPath == "" {
		opts.DBPath = filepath.Join(dataDir, "sessions.db")
	}
	if opts.WorktreeRoot == "" {
		opts.WorktreeRoot = filepath.Join(dataDir, "worktrees")
	}
	if opts.ProviderRoot == "" {
		opts.ProviderRoot = filepath.Join(dataDir, "providers")
	}
	if opts.ActivityRoot == "" {
		opts.ActivityRoot = filepath.Join(dataDir, "activity")
	}
	if opts.AgentSessionRoot == "" {
		opts.AgentSessionRoot = filepath.Join(dataDir, "agent-sessions")
	}
	for name, value := range map[string]string{
		"DBPath": opts.DBPath, "WorktreeRoot": opts.WorktreeRoot,
		"ProviderRoot": opts.ProviderRoot, "ActivityRoot": opts.ActivityRoot,
		"AgentSessionRoot": opts.AgentSessionRoot,
	} {
		if !filepath.IsAbs(value) {
			return nil, fmt.Errorf("%w: %s must be absolute", ErrInvalidRequest, name)
		}
	}
	if opts.MaxPTYSessions <= 0 {
		opts.MaxPTYSessions = 128
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.NewID == nil {
		opts.NewID = defaultNewID
	}
	if opts.Warnf == nil {
		opts.Warnf = func(string, ...any) {}
	}

	detector := opts.HarnessDetector
	if detector == nil {
		detector = harness.NewDetector()
	}
	providerFiles := opts.ProviderFiles
	if providerFiles == nil {
		homeDir, _ := os.UserHomeDir()
		materializer, err := provider.NewMaterializer(provider.MaterializerOptions{
			Root: opts.ProviderRoot, HomeDir: homeDir, Env: detector.Environ(), NoSeed: true,
		})
		if err != nil {
			return nil, err
		}
		providerFiles = providerScopeMaterializer{m: materializer}
	}
	runner, err := execx.NewLocal(execx.Options{BaseEnv: detector.Environ()})
	if err != nil {
		return nil, err
	}
	gitEngine, err := gitx.New(runner, gitx.Options{})
	if err != nil {
		return nil, err
	}
	s := &Service{
		opts:           opts,
		detector:       detector,
		providerFiles:  providerFiles,
		git:            gitEngine,
		pty:            ptyx.NewManager(ptyx.ManagerOptions{MaxSessions: opts.MaxPTYSessions}),
		events:         newEventHub(),
		runtimes:       make(map[string]*sessionRuntime),
		locks:          make(map[string]*sync.Mutex),
		transitions:    make(chan activity.Transition, 256),
		transitionStop: make(chan struct{}),
		transitionDone: make(chan struct{}),
	}
	activityService, err := activity.New(activity.Options{
		Root: opts.ActivityRoot,
		OnTransition: func(t activity.Transition) {
			select {
			case <-s.transitionStop:
				return
			default:
			}
			select {
			case s.transitions <- t:
			default:
				s.transitionsDropped.Store(true)
			}
		},
	})
	if err != nil {
		return nil, err
	}
	s.activity = activityService
	return s, nil
}

// Start opens and migrates the store, reconciles active rows, and starts the
// activity ingress and event drainer.
func (s *Service) Start(ctx context.Context) error {
	if ctx == nil {
		return fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrClosed
	}
	if s.started {
		s.mu.Unlock()
		return nil
	}
	s.mu.Unlock()

	if err := os.MkdirAll(s.opts.DataDir, 0o700); err != nil {
		return err
	}
	if sweeper, ok := s.providerFiles.(interface{ Sweep(context.Context) error }); ok {
		if err := sweeper.Sweep(ctx); err != nil {
			s.addWarning("provider sweep unavailable: " + err.Error())
		}
	}
	st, err := openStore(s.opts.DBPath)
	if err != nil {
		return err
	}
	if err := st.recoverActive(ctx, s.nowMillis()); err != nil {
		_ = st.Close()
		return err
	}
	s.mu.Lock()
	s.store = st
	s.mu.Unlock()

	if err := s.activity.Start(ctx); err != nil {
		s.addWarning("activity ingress unavailable: " + err.Error())
	}
	go s.drainTransitions()

	s.mu.Lock()
	s.started = true
	s.mu.Unlock()
	return nil
}

// Close stops all live sessions, marks active rows unavailable, and closes the
// service. It is idempotent.
func (s *Service) Close() error {
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	started := s.started
	st := s.store
	s.mu.Unlock()

	if started && st != nil {
		_ = st.recoverActive(context.Background(), s.nowMillis())
	}
	s.mu.Lock()
	s.shutdown = true
	s.mu.Unlock()
	if s.pty != nil {
		_ = s.pty.Close()
	}
	if s.activity != nil {
		_ = s.activity.Close()
	}
	if started {
		close(s.transitionStop)
		<-s.transitionDone
	}
	s.events.close()
	if st != nil {
		return st.Close()
	}
	return nil
}

// Warnings returns service-level warnings accumulated at Start.
func (s *Service) Warnings() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.warnings...)
}

// Subscribe returns a bounded event subscription. Slow subscribers receive an
// EventLagged notice and can resync with Get/List.
func (s *Service) Subscribe(buffer int) (*Subscription, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	if !s.started {
		return nil, ErrNotStarted
	}
	return s.events.subscribe(buffer), nil
}

func (s *Service) addWarning(value string) {
	s.mu.Lock()
	s.warnings = append(s.warnings, value)
	s.mu.Unlock()
	if s.opts.Warnf != nil {
		s.opts.Warnf("%s", value)
	}
}

func (s *Service) now() time.Time   { return s.opts.Now() }
func (s *Service) nowMillis() int64 { return epochMillis(s.opts.Now()) }

func (s *Service) lockFor(id string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	lock := s.locks[id]
	if lock == nil {
		lock = &sync.Mutex{}
		s.locks[id] = lock
	}
	return lock
}

func (s *Service) mustStore() (*store, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	if !s.started || s.store == nil {
		return nil, ErrNotStarted
	}
	return s.store, nil
}

func (s *Service) runtimeFor(id string) *sessionRuntime {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.runtimes[id]
}

func (s *Service) setRuntime(id string, rt *sessionRuntime) {
	s.mu.Lock()
	if rt == nil {
		delete(s.runtimes, id)
	} else {
		s.runtimes[id] = rt
	}
	s.mu.Unlock()
}

func (s *Service) publishState(rec record) {
	summary := s.activity.Get(rec.ID)
	s.events.publish(Event{
		Kind:          EventStateChanged,
		SessionID:     rec.ID,
		IncarnationID: rec.IncarnationID,
		State:         rec.State,
		ExitCode:      cloneInt(rec.ExitCode),
		Error:         cloneError(rec.Error),
		Activity:      cloneSummary(&summary),
		At:            s.now(),
	})
}

func (s *Service) publishRemoved(sessionID string) {
	s.events.publish(Event{Kind: EventRemoved, SessionID: sessionID, At: s.now()})
}

func (s *Service) currentIncarnation(id string) string {
	rt := s.runtimeFor(id)
	if rt == nil {
		return ""
	}
	return rt.incarnationID
}

func (s *Service) snapshot(rec record) Snapshot {
	activitySummary := s.activity.Get(rec.ID)
	return Snapshot{
		ID:              rec.ID,
		RepoID:          rec.RepoID,
		RepoPath:        rec.RepoPath,
		ProviderID:      rec.ProviderID,
		Harness:         rec.Harness,
		Worktree:        Worktree{ID: rec.WorktreeID, Path: rec.WorktreePath, Branch: rec.Branch, BaseOID: rec.BaseOID},
		State:           rec.State,
		IncarnationID:   rec.IncarnationID,
		ExitCode:        cloneInt(rec.ExitCode),
		ExitRequested:   rec.ExitRequested,
		Error:           cloneError(rec.Error),
		ResumeAvailable: s.resumeAvailable(rec),
		CreatedAt:       timeFromMillis(rec.CreatedAt),
		UpdatedAt:       timeFromMillis(rec.UpdatedAt),
		Activity:        activitySummary,
	}
}

func (s *Service) resumeAvailable(rec record) bool {
	if rec.State.Active() || rec.ResumeToken == "" {
		return false
	}
	def, ok := harness.Lookup(rec.Harness)
	if !ok || len(def.ResumeArgs) == 0 {
		return false
	}
	if def.SessionDirEnv != "" && !sessionDirHasFiles(s.agentSessionDir(rec)) {
		return false
	}
	return true
}

func (s *Service) agentSessionDir(rec record) string {
	return filepath.Join(s.opts.AgentSessionRoot, rec.ID, rec.Harness)
}

func sessionDirHasFiles(dir string) bool {
	found := false
	_ = filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !entry.IsDir() {
			found = true
			return fs.SkipAll
		}
		return nil
	})
	return found
}

func cloneInt(value *int) *int {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func cloneError(value *SessionError) *SessionError {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func (s *Service) drainTransitions() {
	defer close(s.transitionDone)
	for {
		select {
		case <-s.transitionStop:
			return
		case t := <-s.transitions:
			s.handleTransition(t)
		}
		if s.transitionsDropped.Swap(false) {
			s.resyncResumeTokens()
		}
	}
}

func (s *Service) resyncResumeTokens() {
	if _, err := s.mustStore(); err != nil {
		return
	}
	for _, item := range s.activity.List() {
		rt := s.runtimeFor(item.SessionID)
		if rt == nil || rt.harness != string(provider.Claude) {
			continue
		}
		token := s.activity.HarnessSessionID(item.SessionID)
		if token != "" {
			s.persistResumeToken(item.SessionID, rt, token)
		}
	}
}

func (s *Service) handleTransition(t activity.Transition) {
	rt := s.runtimeFor(t.SessionID)
	if rt == nil || rt.incarnationID != t.IncarnationID {
		return
	}
	if t.HarnessSessionID != "" && rt.harness == string(provider.Claude) {
		s.persistResumeToken(t.SessionID, rt, t.HarnessSessionID)
	}
	s.events.publish(Event{
		Kind:          EventActivityChanged,
		SessionID:     t.SessionID,
		IncarnationID: t.IncarnationID,
		Activity:      cloneSummary(&t.Next),
		At:            s.now(),
	})
}

func cloneSummary(value *activity.Summary) *activity.Summary {
	if value == nil {
		return nil
	}
	copied := *value
	copied.Subagents = append([]activity.Subagent(nil), value.Subagents...)
	return &copied
}

func (s *Service) persistResumeToken(sessionID string, rt *sessionRuntime, token string) {
	if rt == nil {
		return
	}
	rt.mu.Lock()
	if rt.resumeToken == token {
		rt.mu.Unlock()
		return
	}
	rt.resumeToken = token
	rt.mu.Unlock()
	st, err := s.mustStore()
	if err == nil {
		_ = st.setResumeToken(context.Background(), sessionID, token, s.nowMillis())
	}
}

// closePrepared releases activity and provider artifacts for one incarnation.
// Both cleanups are idempotent.
func (s *Service) closePrepared(rt *sessionRuntime) {
	if rt == nil {
		return
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if rt.prepared != nil && !rt.preparedClosed {
		rt.preparedClosed = true
		if rt.prepared.Close != nil {
			_ = rt.prepared.Close()
		}
	}
	if rt.providerClean != nil && !rt.providerClosed {
		rt.providerClosed = true
		_ = rt.providerClean()
	}
}

func (s *Service) markStopRequested(id, incarnationID string) {
	s.mu.Lock()
	rt := s.runtimes[id]
	s.mu.Unlock()
	if rt == nil || rt.incarnationID != incarnationID {
		return
	}
	rt.mu.Lock()
	rt.stopRequested = true
	rt.mu.Unlock()
}

func (s *Service) stopWasRequested(rt *sessionRuntime) bool {
	if rt == nil {
		return false
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	return rt.stopRequested
}
