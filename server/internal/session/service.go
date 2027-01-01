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
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

type sessionRuntime struct {
	mu             sync.Mutex
	pty            TerminalSession
	chat           ChatSession
	prepared       *activity.Prepared
	incarnationID  string
	harness        string
	resumeToken    string
	stopRequested  bool
	preparedClosed bool
	providerClean  func() error
	providerClosed bool
	chatClosed     bool
	chatWork       *chatWorkState
}

// chatWorkState tracks one live chat's background task/subagent roster for
// activity projection and history snapshots.
type chatWorkState struct {
	mu          sync.Mutex
	tasks       map[string]chatWorkTask
	subagents   map[string]string
	turnActive  bool
	lastState   activity.TerminalState
	lastOutcome *activity.Outcome
	lastUnread  bool
}

type chatWorkTask struct {
	kind    string
	state   string
	ambient bool
}

func newChatWorkState() *chatWorkState {
	completed := activity.OutcomeCompleted
	return &chatWorkState{
		tasks:       make(map[string]chatWorkTask),
		subagents:   make(map[string]string),
		lastState:   activity.TerminalDone,
		lastOutcome: &completed,
	}
}

func (c *chatWorkState) setTurnActive(active bool) {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.turnActive = active
	c.mu.Unlock()
}

func (c *chatWorkState) finishTurn(state activity.TerminalState, outcome *activity.Outcome, unread bool) {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.turnActive = false
	c.lastState = state
	c.lastOutcome = outcome
	c.lastUnread = unread
	c.mu.Unlock()
}

func (c *chatWorkState) updateTask(id, kind, state string, ambient bool) {
	if c == nil || id == "" {
		return
	}
	c.mu.Lock()
	c.tasks[id] = chatWorkTask{kind: kind, state: state, ambient: ambient}
	c.mu.Unlock()
}

func (c *chatWorkState) updateSubagent(id, state string) {
	if c == nil || id == "" {
		return
	}
	c.mu.Lock()
	c.subagents[id] = state
	c.mu.Unlock()
}

func (c *chatWorkState) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.tasks = make(map[string]chatWorkTask)
	c.subagents = make(map[string]string)
	c.turnActive = false
	c.mu.Unlock()
}

func (c *chatWorkState) counts() (agents, nonAgents int) {
	if c == nil {
		return 0, 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, task := range c.tasks {
		if task.ambient || !chatWorkActiveState(task.state) {
			continue
		}
		switch task.kind {
		case "agent", "workflow":
			agents++
		default:
			nonAgents++
		}
	}
	for _, state := range c.subagents {
		if state == "working" {
			agents++
		}
	}
	return agents, nonAgents
}

func (c *chatWorkState) snapshot() (turnActive bool, state activity.TerminalState, outcome *activity.Outcome, unread bool) {
	if c == nil {
		completed := activity.OutcomeCompleted
		return false, activity.TerminalDone, &completed, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	var copied *activity.Outcome
	if c.lastOutcome != nil {
		value := *c.lastOutcome
		copied = &value
	}
	return c.turnActive, c.lastState, copied, c.lastUnread
}

func chatWorkActiveState(state string) bool {
	switch state {
	case "working", "monitoring", "waiting":
		return true
	default:
		return false
	}
}

type Service struct {
	opts Options

	detector      HarnessDetector
	providerFiles ProviderFiles
	pty           *ptyx.Manager
	activity      *activity.Service
	events        *eventHub
	chat          ChatRuntime

	startMu  sync.Mutex
	mu       sync.Mutex
	store    *hostdata.Store
	started  bool
	closed   bool
	shutdown bool

	runtimes map[string]*sessionRuntime
	locks    map[string]*sync.Mutex
	warnings []string

	reasoningMu      sync.Mutex
	reasoningStarted map[string]int64

	transitions        chan activity.Transition
	transitionStop     chan struct{}
	transitionDone     chan struct{}
	transitionsDropped atomic.Bool
	adoptions          map[string]Adoption
}

// New validates options and constructs the service without spawning
// processes. The host owns Store and closes it after session.Close.
func New(opts Options) (*Service, error) {
	if !filepath.IsAbs(opts.DataDir) || strings.IndexByte(opts.DataDir, 0) >= 0 {
		return nil, fmt.Errorf("%w: DataDir must be an absolute path", ErrInvalidRequest)
	}
	if opts.Store == nil {
		return nil, fmt.Errorf("%w: Store is required", ErrInvalidRequest)
	}
	if opts.Worktrees == nil {
		return nil, fmt.Errorf("%w: Worktrees resolver is required", ErrInvalidRequest)
	}
	dataDir := filepath.Clean(opts.DataDir)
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
		"ProviderRoot": opts.ProviderRoot, "ActivityRoot": opts.ActivityRoot,
		"AgentSessionRoot": opts.AgentSessionRoot,
	} {
		if !filepath.IsAbs(value) {
			return nil, fmt.Errorf("%w: %s must be absolute", ErrInvalidRequest, name)
		}
	}
	opts.DataDir = dataDir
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
	s := &Service{
		opts:             opts,
		detector:         detector,
		providerFiles:    providerFiles,
		pty:              ptyx.NewManager(ptyx.ManagerOptions{MaxSessions: opts.MaxPTYSessions}),
		events:           newEventHub(),
		chat:             opts.Chat,
		store:            opts.Store,
		runtimes:         make(map[string]*sessionRuntime),
		locks:            make(map[string]*sync.Mutex),
		reasoningStarted: make(map[string]int64),
		transitions:      make(chan activity.Transition, 256),
		transitionStop:   make(chan struct{}),
		transitionDone:   make(chan struct{}),
		adoptions:        make(map[string]Adoption),
	}
	for _, adoption := range opts.Adoptions {
		if adoption.Chat != nil || adoption.Terminal != nil {
			s.adoptions[adoption.SessionID] = adoption
		}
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

// Start recovers active rows, adopts owner slots, sweeps disposable provider
// files, and starts activity ingress.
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
	keep := make(map[string]string, len(s.adoptions))
	keepIncarnations := make(map[string]bool, len(s.adoptions))
	for id, adoption := range s.adoptions {
		keep[id] = adoption.IncarnationID
		keepIncarnations[adoption.IncarnationID] = true
	}
	// Provider sweep must not delete ephemeral homes used by adopted live
	// sessions.
	if scoped, ok := s.providerFiles.(interface {
		SweepExcept(context.Context, map[string]bool) error
	}); ok {
		if err := scoped.SweepExcept(ctx, keepIncarnations); err != nil {
			s.addWarning("provider sweep unavailable: " + err.Error())
		}
	} else if len(keep) == 0 {
		if sweeper, ok := s.providerFiles.(interface{ Sweep(context.Context) error }); ok {
			if err := sweeper.Sweep(ctx); err != nil {
				s.addWarning("provider sweep unavailable: " + err.Error())
			}
		}
	}
	store := s.store
	if len(keep) == 0 {
		if _, err := store.Sessions().RecoverActive(ctx, s.now()); err != nil {
			return err
		}
	} else {
		if _, err := store.Sessions().RecoverActiveExcept(ctx, keep, s.now()); err != nil {
			return err
		}
	}
	// Anything that already ended before this host process started is history;
	// it must not raise attention when the app opens (including migrated rows).
	if _, err := store.Sessions().AcknowledgeTerminal(ctx, s.now()); err != nil {
		return err
	}
	if len(keep) == 0 {
		if _, err := store.Chat().ExpirePendingRequests(ctx, s.now()); err != nil {
			return err
		}
		if _, err := store.Chat().FailOpenTurns(ctx, "host restarted before the turn ended", s.now()); err != nil {
			return err
		}
		if _, err := store.Chat().SettleOpenWork(ctx, "unverifiable", "unverifiable", s.now()); err != nil {
			return err
		}
	} else {
		if _, err := store.Chat().ExpirePendingRequestsExcept(ctx, keep, s.now()); err != nil {
			return err
		}
		if _, err := store.Chat().FailOpenTurnsExcept(ctx, keep, "host restarted before the turn ended", s.now()); err != nil {
			return err
		}
		if _, err := store.Chat().SettleOpenWorkExcept(ctx, keepIncarnations, "unverifiable", "unverifiable", s.now()); err != nil {
			return err
		}
	}
	if !s.opts.ExternalActivity && s.activity != nil {
		if err := s.activity.Start(ctx); err != nil {
			s.addWarning("activity ingress unavailable: " + err.Error())
		}
	}
	go s.drainTransitions()
	if s.opts.OwnerActivity != nil {
		go s.consumeOwnerActivity(s.opts.OwnerActivity)
	}
	if s.chat != nil {
		go func() {
			if err := s.chat.Start(ctx); err != nil {
				s.addWarning("chat bridge unavailable: " + err.Error())
			}
		}()
	}
	s.mu.Lock()
	s.started = true
	s.mu.Unlock()
	if err := s.adoptSessions(ctx); err != nil {
		return err
	}
	s.reconcileOwnerBindings(ctx)
	return nil
}

// Close stops all live sessions, marks active rows unavailable, and closes the
// service. When sessions are owned by a daemon slot, Close only detaches the
// host runtime and leaves daemon sessions alive (host handover/crash).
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
	s.mu.Unlock()

	if s.opts.TerminalOwner != nil {
		// Owner-driven shutdown: do not mark active sessions unavailable and do
		// not stop daemon processes. Proxy watchers see s.shutdown and return.
		s.mu.Lock()
		s.shutdown = true
		runtimes := make([]*sessionRuntime, 0, len(s.runtimes))
		for _, rt := range s.runtimes {
			runtimes = append(runtimes, rt)
		}
		s.mu.Unlock()
		for _, rt := range runtimes {
			if rt.pty != nil {
				_ = rt.pty.Close()
			}
		}
		if s.activity != nil {
			_ = s.activity.Close()
		}
		if started {
			close(s.transitionStop)
			<-s.transitionDone
		}
		s.events.close()
		return nil
	}

	if started {
		_, _ = s.store.Sessions().RecoverActive(context.Background(), s.now())
	}
	s.mu.Lock()
	s.shutdown = true
	s.mu.Unlock()
	if s.pty != nil {
		_ = s.pty.Close()
	}
	if s.chat != nil {
		_ = s.chat.Close(context.Background())
	}
	s.mu.Lock()
	runtimes := make([]*sessionRuntime, 0, len(s.runtimes))
	for _, rt := range s.runtimes {
		runtimes = append(runtimes, rt)
	}
	s.mu.Unlock()
	for _, rt := range runtimes {
		s.closePrepared(rt)
	}
	if s.activity != nil {
		_ = s.activity.Close()
	}
	if started {
		close(s.transitionStop)
		<-s.transitionDone
	}
	s.events.close()
	return nil
}

// Warnings returns service-level warnings accumulated at Start.
func (s *Service) Warnings() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.warnings...)
}

// ChatAdapters returns the bridge's available chat adapters, if any.
func (s *Service) ChatAdapters() []ChatAdapterInfo {
	if s.chat == nil {
		return nil
	}
	if len(s.chat.Adapters()) == 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = s.chat.Start(ctx)
		cancel()
	}
	return append([]ChatAdapterInfo(nil), s.chat.Adapters()...)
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

func (s *Service) now() time.Time { return s.opts.Now().UTC() }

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

func (s *Service) mustStore() (*hostdata.Store, error) {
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

func (s *Service) publishState(rec hostdata.Session) {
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

func (s *Service) snapshot(rec hostdata.Session) Snapshot {
	activitySummary := s.activity.Get(rec.ID)
	kind := normalizeChatKind(rec.Kind)
	var permissionMode ChatPermissionMode
	if kind == KindChat {
		permissionMode = ChatPermissionFullAccess
		if chat, err := s.store.Chat().GetChatSession(context.Background(), rec.ID); err == nil {
			permissionMode = chat.PermissionMode
		}
	}
	return Snapshot{
		ID:              rec.ID,
		WorktreeID:      rec.WorktreeID,
		BotID:           rec.BotID,
		GroupID:         rec.GroupID,
		BotHome:         rec.BotHome,
		Archived:        rec.Archived,
		Title:           rec.Title,
		Kind:            kind,
		Harness:         rec.Harness,
		ProviderID:      rec.ProviderID,
		ApprovalMode:    rec.ApprovalMode,
		PermissionMode:  permissionMode,
		Cwd:             rec.Cwd,
		State:           rec.State,
		IncarnationID:   rec.IncarnationID,
		ExitCode:        cloneInt(rec.ExitCode),
		ExitRequested:   rec.ExitRequested,
		Error:           cloneError(rec.Error),
		ResumeAvailable: s.resumeAvailable(rec),
		ExitedAt:        cloneTime(rec.ExitedAt),
		AttentionAcked:  attentionAcked(rec),
		CreatedAt:       rec.CreatedAt,
		UpdatedAt:       rec.UpdatedAt,
		Activity:        activitySummary,
	}
}

// attentionAcked reports whether a terminal attention item was acknowledged
// after the exit that raised it. A later exit (resume then fail again) raises
// attention again because its ExitedAt is newer than the acknowledgement.
func attentionAcked(rec hostdata.Session) bool {
	if rec.AttentionAckedAt == nil {
		return false
	}
	if rec.ExitedAt != nil && rec.AttentionAckedAt.Before(*rec.ExitedAt) {
		return false
	}
	return true
}

func cloneTime(value *time.Time) *time.Time {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func (s *Service) resumeAvailable(rec hostdata.Session) bool {
	if rec.Harness == ShellHarness {
		return false
	}
	if normalizeChatKind(rec.Kind) == KindChat {
		if rec.State.Active() || s.chat == nil {
			return false
		}
		chat, err := s.store.Chat().GetChatSession(context.Background(), rec.ID)
		return err == nil && chat.ProviderHandle != ""
	}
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

func (s *Service) agentSessionDir(rec hostdata.Session) string {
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
	store, err := s.mustStore()
	if err == nil {
		_ = store.Sessions().SetResumeToken(context.Background(), sessionID, token, s.now())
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
