package activity

// ApplyChat records structured-chat activity. The chat runtime is the
// authority for its own state; this method only projects it into the shared
// attention/activity shape.
func (s *Service) ApplyChat(update ChatUpdate) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	now := s.nowMillis()
	s.mu.Lock()
	e := s.entryForLocked(update.SessionID)
	previous := e.activity
	e.incarnationID = update.IncarnationID
	e.harness = update.Harness
	next := e.activity
	next.Source = SourceChat
	next.Since = now
	next.State = StateIdle
	next.WorkingMode = ""
	next.BackgroundAgents = update.BackgroundAgents
	next.BackgroundNonAgents = update.BackgroundNonAgents
	switch update.State {
	case TerminalWorking:
		next.State = StateWorking
		next.Outcome = nil
		next.Unread = false
	case TerminalWaiting:
		next.State = StateWaiting
	case TerminalIdle:
		next.State = StateIdle
		next.Outcome = nil
	case TerminalDone:
		next.State = StateIdle
		completed := OutcomeCompleted
		next.Outcome = &completed
	case TerminalError:
		next.State = StateIdle
		failed := OutcomeFailed
		next.Outcome = &failed
	}
	next.ToolName = cloneStringPtr(update.ToolName)
	if update.Prompt != nil {
		next.Prompt = cloneStringPtr(update.Prompt)
	}
	if update.Message != nil {
		next.Message = capText(*update.Message)
	} else if update.State == TerminalWorking {
		next.Message = nil
	}
	if update.Outcome != nil {
		next.Outcome = cloneOutcomePtr(update.Outcome)
	}
	var attention *AttentionKind
	if update.Kind != nil {
		switch *update.Kind {
		case ProgramPermission:
			value := AttentionPermission
			attention = &value
		case ProgramQuestion:
			value := AttentionQuestion
			attention = &value
		}
	}
	next.AttentionKind = attention
	if update.Unread {
		next.Unread = true
	}
	if next.hasBackgroundWork() &&
		update.State != TerminalWorking && update.State != TerminalWaiting {
		// The turn ended but background work still owns the session. Running
		// agents/workflows stay ordinary Working; shells and monitors alone
		// report Monitoring background tasks.
		next.State = StateWorking
		next.WorkingMode = next.backgroundWorkingMode()
		next.Unread = false
		next.ToolName = nil
	} else if update.State == TerminalWorking && next.WorkingMode != "" {
		next.WorkingMode = ""
	}
	e.activity = next
	s.mu.Unlock()
	transition := Transition{
		SessionID:     update.SessionID,
		IncarnationID: update.IncarnationID,
		Previous:      previous.summary(),
		Next:          next.summary(),
	}
	if next.State == StateWaiting {
		transition.Attention = "waiting"
	} else if next.Outcome != nil && *next.Outcome == OutcomeCompleted {
		transition.Attention = "done"
	}
	s.emit(transition)
}
