package activity

// ingestHook applies one Claude hook event. Results are strings so tests and
// the HTTP handler can distinguish duplicates from accepted changes.
func (s *Service) ingestHook(event HookEvent) string {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	now := s.nowMillis()
	s.mu.Lock()
	e := s.entries[event.SessionID]
	if e == nil {
		s.mu.Unlock()
		s.reject("unknown-session", event.SessionID, "", string(event.Event))
		return "unknown-session"
	}
	if !e.capabilities.Hook {
		s.mu.Unlock()
		s.reject("unsupported-source", event.SessionID, e.harness, string(event.Event))
		return "unsupported-source"
	}
	if event.IncarnationID != e.incarnationID {
		s.mu.Unlock()
		s.reject("stale-incarnation", event.SessionID, e.harness, string(event.Event))
		return "stale-incarnation"
	}
	sentAt := event.SentAt
	if sentAt == 0 {
		sentAt = now
	}
	if e.lastSentAt > 0 && sentAt < e.lastSentAt-EventSkew.Milliseconds() {
		s.mu.Unlock()
		s.reject("stale-event", event.SessionID, e.harness, string(event.Event))
		return "stale"
	}
	e.lastHookAt = now

	fingerprint := string(event.Event) + "|" + value(event.PromptID) + "|" + value(event.ToolName)
	_, seen := e.seen[fingerprint]
	e.seen[fingerprint] = struct{}{}
	if len(e.seen) > 512 {
		for key := range e.seen {
			delete(e.seen, key)
			break
		}
	}

	previous := e.activity
	if event.Event == HookStop && event.PromptID != nil && previous.PromptID != nil &&
		*event.PromptID != *previous.PromptID {
		s.mu.Unlock()
		s.reject("stale-turn", event.SessionID, e.harness, string(event.Event))
		return "stale"
	}

	if sentAt > e.lastSentAt {
		e.lastSentAt = sentAt
	}
	next := applyHook(previous, event, now)
	if seen && sameActivity(previous, next) {
		s.mu.Unlock()
		return "duplicate"
	}
	e.activity = next
	if next.State == StateWorking {
		e.sawWorking = true
	}
	if next.Outcome != nil || event.Event == HookSessionStart {
		e.sawWorking = false
	}
	attention := ""
	switch event.Event {
	case HookStop, HookStopFailure:
		if next.State == StateIdle {
			attention = "done"
		}
	case HookPermissionRequest:
		attention = "waiting"
	case HookPreToolUse:
		if next.State == StateWaiting {
			attention = "waiting"
		}
	}
	transition := Transition{
		SessionID:        event.SessionID,
		IncarnationID:    e.incarnationID,
		Previous:         previous.summary(),
		Next:             next.summary(),
		HarnessSessionID: value(next.ClaudeSessionID),
		Attention:        attention,
	}
	s.mu.Unlock()
	s.emit(transition)
	if seen {
		return "duplicate"
	}
	return "accepted"
}

func (s *Service) ingestTerminal(event TerminalEvent) string {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	if event.Source != SourceProgram && event.Source != SourceTitle {
		s.reject("unsupported-source", event.SessionID, event.Harness, string(event.Source))
		return "unsupported-source"
	}
	now := s.nowMillis()
	s.mu.Lock()
	e := s.entries[event.SessionID]
	if e == nil {
		s.mu.Unlock()
		s.reject("unknown-session", event.SessionID, event.Harness, string(event.Source))
		return "unknown-session"
	}
	if event.IncarnationID != e.incarnationID {
		s.mu.Unlock()
		s.reject("stale-incarnation", event.SessionID, event.Harness, string(event.Source))
		return "stale-incarnation"
	}
	if event.Harness != "" && event.Harness != e.harness {
		s.mu.Unlock()
		s.reject("harness-mismatch", event.SessionID, event.Harness, string(event.Source))
		return "harness-mismatch"
	}
	supported := false
	switch event.Source {
	case SourceProgram:
		supported = e.capabilities.Program
	case SourceTitle:
		supported = e.capabilities.Title
	}
	if !supported {
		s.mu.Unlock()
		s.reject("unsupported-source", event.SessionID, event.Harness, string(event.Source))
		return "unsupported-source"
	}
	if event.Source == SourceProgram && event.App != nil {
		if app := appHarness(*event.App); app != "" && app != e.harness {
			s.mu.Unlock()
			s.reject("app-mismatch", event.SessionID, event.Harness, string(event.Source))
			return "app-mismatch"
		}
	}

	previous := e.activity
	hookRecent := e.lastHookAt > 0 && now-e.lastHookAt <= HookSeniority.Milliseconds()
	if event.Source == SourceTitle && hookRecent {
		s.mu.Unlock()
		return "hook-senior"
	}
	if event.Source == SourceProgram && event.State == TerminalWorking && hookRecent {
		s.mu.Unlock()
		return "hook-senior"
	}
	// A spinner can lag behind a permission prompt; never clear a wait with it.
	if event.State == TerminalWorking && previous.State == StateWaiting {
		s.mu.Unlock()
		return "not-actionable"
	}
	// Claude's terminal title/OSC reports the main turn end too; background
	// tasks keep the session working until a fresh Stop inventory clears them.
	if previous.hasBackgroundWork() && terminalEventSettlesBackgroundWork(event) {
		s.mu.Unlock()
		return "background-work"
	}
	// Codex reports an ordinary run ending as working -> idle. Claude and Pi
	// use done for a completed turn and keep idle for cancel/startup.
	if event.Source == SourceProgram && e.harness == "codex" &&
		event.State == TerminalIdle && e.sawWorking {
		event.State = TerminalDone
	}
	// Pi reports manual context compaction as working -> done too, but it is
	// not a user turn. Treat the settling done as idle so it does not create a
	// completed outcome or unread attention.
	if event.Source == SourceProgram && e.harness == "pi" {
		switch {
		case event.State == TerminalWorking && event.Compacting:
			e.compacting = true
		case event.State == TerminalDone && e.compacting:
			event.State = TerminalIdle
			e.compacting = false
			e.sawWorking = false
		case event.State == TerminalIdle || event.State == TerminalError:
			e.compacting = false
		}
	}

	next := applyTerminal(previous, event, now)
	if sameActivity(previous, next) {
		s.mu.Unlock()
		return "duplicate"
	}
	e.activity = next
	if next.State == StateWorking {
		e.sawWorking = true
	}
	if next.Outcome != nil {
		e.sawWorking = false
	}
	transition := Transition{
		SessionID:        event.SessionID,
		IncarnationID:    e.incarnationID,
		Previous:         previous.summary(),
		Next:             next.summary(),
		HarnessSessionID: value(next.ClaudeSessionID),
		Attention:        terminalAttention(previous, next),
	}
	s.mu.Unlock()
	s.emit(transition)
	return "accepted"
}

func (s *Service) ingestPlugin(event PluginEvent) string {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	if event.SharedServer {
		return "shared-server"
	}
	if s.opts.PluginActivityEnabled != nil && !s.opts.PluginActivityEnabled() {
		return "disabled"
	}
	now := s.nowMillis()
	s.mu.Lock()
	e := s.entries[event.SessionID]
	if e == nil {
		s.mu.Unlock()
		s.reject("unknown-session", event.SessionID, event.Harness, "plugin")
		return "unknown-session"
	}
	if !e.capabilities.Plugin {
		s.mu.Unlock()
		s.reject("unsupported-source", event.SessionID, event.Harness, "plugin")
		return "unsupported-source"
	}
	if event.IncarnationID != e.incarnationID {
		s.mu.Unlock()
		s.reject("stale-incarnation", event.SessionID, event.Harness, "plugin")
		return "stale-incarnation"
	}
	if event.Harness != "" && event.Harness != e.harness {
		s.mu.Unlock()
		s.reject("harness-mismatch", event.SessionID, event.Harness, "plugin")
		return "harness-mismatch"
	}
	sentAt := event.SentAt
	if sentAt == 0 {
		sentAt = now
	}
	if e.lastSentAt > 0 && sentAt < e.lastSentAt-EventSkew.Milliseconds() {
		s.mu.Unlock()
		s.reject("stale-event", event.SessionID, event.Harness, "plugin")
		return "stale"
	}
	if sentAt > e.lastSentAt {
		e.lastSentAt = sentAt
	}
	previous := e.activity
	next := applyPlugin(previous, event, now)
	if sameActivity(previous, next) {
		s.mu.Unlock()
		return "duplicate"
	}
	e.activity = next
	transition := Transition{
		SessionID:        event.SessionID,
		IncarnationID:    e.incarnationID,
		Previous:         previous.summary(),
		Next:             next.summary(),
		HarnessSessionID: value(next.ClaudeSessionID),
		Attention:        terminalAttention(previous, next),
	}
	s.mu.Unlock()
	s.emit(transition)
	return "accepted"
}

func terminalEventSettlesBackgroundWork(event TerminalEvent) bool {
	if event.Source == SourceTitle {
		return event.State == TerminalIdle
	}
	switch event.State {
	case TerminalDone, TerminalIdle, TerminalError:
		return true
	default:
		return false
	}
}

func terminalAttention(previous, next Activity) string {
	if next.State == StateWaiting && previous.State != StateWaiting {
		return "waiting"
	}
	if next.State == StateIdle && next.Outcome != nil &&
		(previous.State != StateIdle || !sameOutcomePtr(previous.Outcome, next.Outcome)) {
		return "done"
	}
	return ""
}

func appHarness(app string) string {
	switch app {
	case "claude", "claude-code":
		return "claude"
	case "codex":
		return "codex"
	case "opencode", "opencode2":
		return "opencode"
	case "pi":
		return "pi"
	default:
		return ""
	}
}
