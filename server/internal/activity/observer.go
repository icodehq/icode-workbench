package activity

// Observer is the ptyx output observer for one session. It parses OSC 7501
// reports and terminal titles, feeds the activity service, and returns small
// control replies (the OSC support probe). It does not strip or otherwise
// modify PTY output.
//
// Observe is called from the PTY reader goroutine; it is not safe for concurrent
// use, and it must remain fast.
type Observer struct {
	service       *Service
	sessionID     string
	incarnationID string
	harness       string
	capabilities  Capabilities

	parser         terminalParser
	lastProgramSig string
	lastTitleState TerminalState
	seq            uint64
}

func newObserver(service *Service, spec Spec) *Observer {
	if !spec.Capabilities.Program && !spec.Capabilities.Title {
		return nil
	}
	return &Observer{
		service:       service,
		sessionID:     spec.SessionID,
		incarnationID: spec.IncarnationID,
		harness:       spec.Harness,
		capabilities:  spec.Capabilities,
	}
}

// Observe parses one raw PTY chunk and returns control replies. It never
// mutates chunk.
func (o *Observer) Observe(chunk []byte) [][]byte {
	if o == nil || o.service == nil {
		return nil
	}
	events, replies := o.parser.feed(chunk)
	if !o.capabilities.Program {
		replies = nil
	}
	for _, parsed := range events {
		switch parsed.source {
		case SourceProgram:
			if !o.capabilities.Program {
				continue
			}
			signature := string(parsed.state)
			if parsed.kind != nil {
				signature += "|" + string(*parsed.kind)
			}
			if parsed.app != nil {
				signature += "|" + *parsed.app
			}
			if parsed.compacting {
				signature += "|compacting"
			}
			if signature == o.lastProgramSig {
				continue
			}
			o.lastProgramSig = signature
			o.seq++
			o.service.ingestTerminal(TerminalEvent{
				SessionID:     o.sessionID,
				Harness:       o.harness,
				IncarnationID: o.incarnationID,
				Source:        SourceProgram,
				State:         parsed.state,
				Kind:          parsed.kind,
				App:           parsed.app,
				Compacting:    parsed.compacting,
				Seq:           o.seq,
			})
		case SourceTitle:
			if !o.capabilities.Title || parsed.title == nil {
				continue
			}
			state, ok := ClassifyTerminalTitle(*parsed.title)
			if !ok {
				if o.lastTitleState == TerminalWorking {
					o.lastTitleState = TerminalIdle
					o.seq++
					title := *parsed.title
					o.service.ingestTerminal(TerminalEvent{
						SessionID:     o.sessionID,
						Harness:       o.harness,
						IncarnationID: o.incarnationID,
						Source:        SourceTitle,
						State:         TerminalIdle,
						Title:         &title,
						Seq:           o.seq,
					})
				}
				continue
			}
			if state == o.lastTitleState {
				continue
			}
			if state == TerminalWorking && o.lastTitleState == TerminalWaiting {
				continue
			}
			o.lastTitleState = state
			o.seq++
			title := *parsed.title
			o.service.ingestTerminal(TerminalEvent{
				SessionID:     o.sessionID,
				Harness:       o.harness,
				IncarnationID: o.incarnationID,
				Source:        SourceTitle,
				State:         state,
				Title:         &title,
				Seq:           o.seq,
			})
		}
	}
	return replies
}
