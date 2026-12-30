package activity

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Options configures a Service.
type Options struct {
	// Root is the app-owned activity data directory. It must be absolute.
	Root string
	// ListenAddr is the activity ingress address. It must be loopback.
	// Empty means 127.0.0.1:0.
	ListenAddr string
	// Now is a test seam; production uses time.Now.
	Now func() time.Time
	// OnTransition receives accepted state changes. It must not call back into
	// the Service; it runs while transitions are serialized.
	OnTransition func(Transition)
	// OnRejected receives reason-only rejections. It never receives payloads.
	// It must not call back into the Service.
	OnRejected func(Reject)
	// PluginActivityEnabled can temporarily disable OpenCode TUI plugin evidence.
	PluginActivityEnabled func() bool
}

type entry struct {
	activity      Activity
	incarnationID string
	harness       string
	version       string
	capabilities  Capabilities
	lastSentAt    int64
	lastHookAt    int64
	sawWorking    bool
	compacting    bool
	seen          map[string]struct{}
}

type tokenRecord struct {
	sessionID     string
	incarnationID string
}

// Service is the authoritative in-memory activity state for live sessions.
type Service struct {
	opts Options

	startMu sync.Mutex

	mu                    sync.Mutex
	entries               map[string]*entry
	tokens                map[string]tokenRecord
	sessionToken          map[string]string
	ingress               *ingress
	claudeSettingsPath    string
	claudeTempDir         string
	openCodeTUIConfigPath string
	staticWarnings        []string
	closed                bool

	emitMu sync.Mutex
}

// New validates options and creates an idle service. Call Start to bind the
// loopback ingress and install app-owned assets.
func New(opts Options) (*Service, error) {
	if opts.Root == "" || !filepath.IsAbs(opts.Root) {
		return nil, &OptionsError{Field: "Root", Reason: "must be an absolute path"}
	}
	if strings.IndexByte(opts.Root, 0) >= 0 {
		return nil, &OptionsError{Field: "Root", Reason: "contains NUL"}
	}
	if opts.ListenAddr == "" {
		opts.ListenAddr = "127.0.0.1:0"
	}
	if err := validateListenAddr(opts.ListenAddr); err != nil {
		return nil, &OptionsError{Field: "ListenAddr", Reason: err.Error()}
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &Service{
		opts:         opts,
		entries:      make(map[string]*entry),
		tokens:       make(map[string]tokenRecord),
		sessionToken: make(map[string]string),
	}, nil
}

// Start binds the ingress and installs the app-owned Claude/OpenCode assets.
// It is idempotent. Static-asset failures are warnings, not launch blockers.
func (s *Service) Start(ctx context.Context) error {
	if ctx == nil {
		return &OptionsError{Field: "context", Reason: "must not be nil"}
	}
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return fmt.Errorf("activity: service is closed")
	}
	if s.ingress != nil {
		s.mu.Unlock()
		return nil
	}
	s.mu.Unlock()

	endpoint, err := startIngress(s.opts.ListenAddr, http.HandlerFunc(s.handleIngress))
	if err != nil {
		return err
	}

	s.mu.Lock()
	s.ingress = endpoint
	s.mu.Unlock()

	warnings := make([]string, 0, 2)
	settingsPath, err := installClaudeSettings(s.opts.Root, endpoint.url)
	if err != nil {
		warnings = append(warnings, "claude-settings-unavailable")
	}
	pluginPath, err := installOpenCodeTUI(s.opts.Root)
	if err != nil {
		warnings = append(warnings, "opencode-tui-plugin-unavailable")
	}
	// Keep Claude's clipboard-image temp files off the system temp directory:
	// a full /tmp otherwise makes image paste fail with "no image in clipboard".
	claudeTempDir := filepath.Join(s.opts.Root, "tmp", "claude")
	if err := os.MkdirAll(claudeTempDir, 0o700); err != nil {
		warnings = append(warnings, "claude-temp-dir-unavailable")
		claudeTempDir = ""
	} else if err := os.Chmod(claudeTempDir, 0o700); err != nil {
		warnings = append(warnings, "claude-temp-dir-unavailable")
		claudeTempDir = ""
	}
	s.mu.Lock()
	s.claudeSettingsPath = settingsPath
	s.claudeTempDir = claudeTempDir
	s.openCodeTUIConfigPath = pluginPath
	s.staticWarnings = warnings
	s.mu.Unlock()
	return nil
}

// Close stops ingress and revokes all tokens. Static assets are intentionally
// left in place for the next Start to overwrite.
func (s *Service) Close() error {
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	endpoint := s.ingress
	s.ingress = nil
	s.tokens = make(map[string]tokenRecord)
	s.sessionToken = make(map[string]string)
	s.mu.Unlock()
	if endpoint != nil {
		return endpoint.close()
	}
	return nil
}

// Prepare validates a session, resets activity for a new incarnation, and
// returns args/env plus the ptyx observer. It never blocks a launch because an
// optional source is unavailable.
func (s *Service) Prepare(spec Spec) (Prepared, error) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	if err := validateSpec(spec); err != nil {
		return Prepared{}, err
	}
	now := s.nowMillis()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return Prepared{}, fmt.Errorf("activity: service is closed")
	}
	e := s.entryForLocked(spec.SessionID)
	if e.incarnationID != spec.IncarnationID {
		e.activity = unknownActivity(now)
		e.lastSentAt = 0
		e.lastHookAt = 0
		e.sawWorking = false
		e.compacting = false
		e.seen = make(map[string]struct{})
	}
	e.incarnationID = spec.IncarnationID
	e.harness = spec.Harness
	e.version = spec.Version
	e.capabilities = spec.Capabilities

	endpointURL := ""
	if s.ingress != nil {
		endpointURL = s.ingress.url
	}
	claudePath := s.claudeSettingsPath
	claudeTempDir := s.claudeTempDir
	pluginPath := s.openCodeTUIConfigPath
	warnings := append([]string(nil), s.staticWarnings...)

	token := ""
	if endpointURL != "" {
		token = s.issueTokenLocked(spec.SessionID, spec.IncarnationID)
	}
	s.mu.Unlock()

	// Adding activity variables must not turn a nil Env (inherit the host
	// environment) into an explicit minimal environment; an explicit empty
	// slice still means "no inherited variables".
	var env []string
	if spec.Env == nil {
		env = os.Environ()
	} else {
		env = append(make([]string, 0, len(spec.Env)), spec.Env...)
	}
	args := make([]string, 0, 2)
	if endpointURL != "" {
		env = setEnv(env, "ICODE_ACTIVITY_URL", endpointURL)
		env = setEnv(env, "ICODE_ACTIVITY_TOKEN", token)
	}
	env = setEnv(env, "ICODE_SESSION_ID", spec.SessionID)
	env = setEnv(env, "ICODE_SESSION_INCARNATION", spec.IncarnationID)

	if spec.Harness == "claude" && claudeTempDir != "" {
		env = setEnv(env, "CLAUDE_CODE_TMPDIR", claudeTempDir)
	}

	if spec.Harness == "pi" {
		env = setEnv(env, "PI_PROGRAM_STATUS", "1")
		if spec.Version != "" && !versionAtLeast(spec.Version, 1, 1, 0) {
			warnings = append(warnings, "pi-program-status-requires-1.1.0")
		}
	}

	if spec.Capabilities.Hook && spec.Harness == "claude" {
		switch {
		case endpointURL == "":
			warnings = append(warnings, "claude-hooks-ingress-unavailable")
		case claudePath == "":
			warnings = append(warnings, "claude-hooks-settings-unavailable")
		case spec.Version != "" && !versionAtLeast(spec.Version, 2, 1, 63):
			warnings = append(warnings, "claude-http-hooks-require-2.1.63")
		default:
			args = append(args, "--settings", claudePath)
		}
	}

	if spec.Capabilities.Plugin && spec.Harness == "opencode" {
		switch {
		case endpointURL == "":
			warnings = append(warnings, "opencode-plugin-ingress-unavailable")
		case pluginPath == "":
			warnings = append(warnings, "opencode-tui-plugin-unavailable")
		default:
			env = setEnv(env, "OPENCODE_TUI_CONFIG", pluginPath)
		}
	}

	observer := newObserver(s, spec)
	prepared := Prepared{
		Args:     args,
		Env:      env,
		Observer: observer,
		Warnings: warnings,
	}
	prepared.Close = func() error {
		if token != "" {
			s.revokeToken(token)
		}
		return nil
	}
	return prepared, nil
}

// BindIncarnation resets state and revokes tokens for a replaced process.
func (s *Service) BindIncarnation(sessionID, incarnationID string) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	now := s.nowMillis()
	s.mu.Lock()
	e := s.entryForLocked(sessionID)
	e.incarnationID = incarnationID
	e.activity = unknownActivity(now)
	e.lastSentAt = 0
	e.lastHookAt = 0
	e.sawWorking = false
	e.compacting = false
	e.seen = make(map[string]struct{})
	s.revokeSessionTokensLocked(sessionID)
	s.mu.Unlock()
}

// Remove deletes a session's state and tokens.
func (s *Service) Remove(sessionID string) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	s.mu.Lock()
	delete(s.entries, sessionID)
	s.revokeSessionTokensLocked(sessionID)
	s.mu.Unlock()
}

// Get returns a session's current summary.
func (s *Service) Get(sessionID string) Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.entries[sessionID]; e != nil {
		return e.activity.summary()
	}
	return unknownActivity(s.nowMillis()).summary()
}

// List returns all session summaries sorted by session ID.
func (s *Service) List() []Snapshot {
	s.mu.Lock()
	snapshots := make([]Snapshot, 0, len(s.entries))
	for id, e := range s.entries {
		snapshots = append(snapshots, Snapshot{SessionID: id, Activity: e.activity.summary()})
	}
	s.mu.Unlock()
	sort.Slice(snapshots, func(i, j int) bool { return snapshots[i].SessionID < snapshots[j].SessionID })
	return snapshots
}

// ClearUnread clears a session's unread marker and emits a transition.
func (s *Service) ClearUnread(sessionID string) bool {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	s.mu.Lock()
	e := s.entries[sessionID]
	if e == nil || !e.activity.Unread {
		s.mu.Unlock()
		return false
	}
	previous := e.activity
	next := e.activity
	next.Unread = false
	e.activity = next
	transition := Transition{
		SessionID:        sessionID,
		IncarnationID:    e.incarnationID,
		Previous:         previous.summary(),
		Next:             next.summary(),
		HarnessSessionID: value(next.ClaudeSessionID),
	}
	s.mu.Unlock()
	s.emit(transition)
	return true
}

// HarnessSessionID returns the newest Claude conversation id for resume.
func (s *Service) HarnessSessionID(sessionID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.entries[sessionID]; e != nil {
		return value(e.activity.ClaudeSessionID)
	}
	return ""
}

// InvalidatePluginActivity drops plugin-derived state without touching hook or
// terminal evidence.
func (s *Service) InvalidatePluginActivity() {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	now := s.nowMillis()
	s.mu.Lock()
	transitions := make([]Transition, 0)
	for sessionID, e := range s.entries {
		if e.activity.Source != SourcePlugin {
			continue
		}
		previous := e.activity
		e.activity = unknownActivity(now)
		transitions = append(transitions, Transition{
			SessionID:        sessionID,
			IncarnationID:    e.incarnationID,
			Previous:         previous.summary(),
			Next:             e.activity.summary(),
			HarnessSessionID: value(e.activity.ClaudeSessionID),
		})
	}
	s.mu.Unlock()
	for _, transition := range transitions {
		s.emit(transition)
	}
}

func (s *Service) entryForLocked(sessionID string) *entry {
	e := s.entries[sessionID]
	if e == nil {
		e = &entry{
			activity: unknownActivity(s.nowMillis()),
			seen:     make(map[string]struct{}),
		}
		s.entries[sessionID] = e
	}
	return e
}

func (s *Service) nowMillis() int64 {
	return s.opts.Now().UnixNano() / int64(time.Millisecond)
}

func (s *Service) emit(transition Transition) {
	if s.opts.OnTransition == nil {
		return
	}
	s.opts.OnTransition(transition)
}

func (s *Service) reject(reason, sessionID, harness, event string) {
	if s.opts.OnRejected == nil {
		return
	}
	s.opts.OnRejected(Reject{Reason: reason, SessionID: sessionID, Harness: harness, Event: event})
}

func (s *Service) issueTokenLocked(sessionID, incarnationID string) string {
	s.revokeSessionTokensLocked(sessionID)
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return ""
	}
	token := base64.RawURLEncoding.EncodeToString(raw[:])
	s.tokens[token] = tokenRecord{sessionID: sessionID, incarnationID: incarnationID}
	s.sessionToken[sessionID] = token
	return token
}

func (s *Service) revokeSessionTokensLocked(sessionID string) {
	if token := s.sessionToken[sessionID]; token != "" {
		delete(s.tokens, token)
		delete(s.sessionToken, sessionID)
	}
}

func (s *Service) revokeToken(token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.tokens[token]
	if !ok {
		return
	}
	delete(s.tokens, token)
	if s.sessionToken[record.sessionID] == token {
		delete(s.sessionToken, record.sessionID)
	}
}

func validateSpec(spec Spec) error {
	if spec.SessionID == "" || len(spec.SessionID) > 128 || strings.IndexByte(spec.SessionID, 0) >= 0 {
		return &SpecError{Field: "SessionID", Reason: "must be 1-128 bytes without NUL"}
	}
	if spec.IncarnationID == "" || len(spec.IncarnationID) > 64 || strings.IndexByte(spec.IncarnationID, 0) >= 0 {
		return &SpecError{Field: "IncarnationID", Reason: "must be 1-64 bytes without NUL"}
	}
	if spec.Harness == "" || strings.IndexByte(spec.Harness, 0) >= 0 {
		return &SpecError{Field: "Harness", Reason: "must be non-empty without NUL"}
	}
	return nil
}

func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	for i, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			env[i] = prefix + value
			return env
		}
	}
	return append(env, prefix+value)
}

func envValue(env []string, key string) string {
	prefix := key + "="
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return entry[len(prefix):]
		}
	}
	return ""
}

// ApplyProjection replaces one session's activity state from a session owner
// daemon transition. Hosts that do not own the activity ingress use this to
// keep snapshots and attention authoritative without starting a local ingress.
func (s *Service) ApplyProjection(sessionID, incarnationID, harness string, summary Summary, claudeSessionID string) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	now := s.nowMillis()
	s.mu.Lock()
	e := s.entryForLocked(sessionID)
	previous := e.activity
	next := e.activity
	e.incarnationID = incarnationID
	e.harness = harness
	if summary.State != "" {
		next.State = summary.State
	}
	next.WorkingMode = summary.WorkingMode
	next.ToolName = cloneStringPtr(summary.ToolName)
	next.Unread = summary.Unread
	next.Outcome = cloneOutcomePtr(summary.Outcome)
	next.Source = summary.Source
	next.Prompt = cloneStringPtr(summary.Prompt)
	next.Message = cloneStringPtr(summary.Message)
	next.AttentionKind = cloneAttentionPtr(summary.AttentionKind)
	next.Subagents = cloneSubagents(summary.Subagents)
	if summary.Since > 0 {
		next.Since = summary.Since
	} else if next.Since == 0 {
		next.Since = now
	}
	if claudeSessionID != "" {
		value := claudeSessionID
		next.ClaudeSessionID = &value
	}
	e.activity = next
	s.mu.Unlock()
	transition := Transition{
		SessionID: sessionID, IncarnationID: incarnationID,
		Previous: previous.summary(), Next: next.summary(),
		HarnessSessionID: value(next.ClaudeSessionID),
	}
	if next.State == StateWaiting {
		transition.Attention = "waiting"
	} else if next.Outcome != nil && *next.Outcome == OutcomeCompleted {
		transition.Attention = "done"
	}
	s.emit(transition)
}
