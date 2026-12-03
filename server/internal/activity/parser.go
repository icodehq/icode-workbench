package activity

import "strings"

const parserPendingMax = 8192

// parsedEvent is provider-neutral in-band evidence. The observer adds session
// identity and capability gating.
type parsedEvent struct {
	source     Source
	state      TerminalState
	kind       *ProgramKind
	app        *string
	title      *string
	compacting bool
}

// terminalParser is a streaming OSC scanner. It never rewrites PTY bytes; it
// only extracts OSC 7501 reports and OSC 0/2 titles. Incomplete sequences are
// retained across chunks, with a bound so a malformed stream cannot grow
// memory indefinitely.
type terminalParser struct {
	pending []byte
}

func (p *terminalParser) feed(chunk []byte) (events []parsedEvent, replies [][]byte) {
	var data []byte
	if len(p.pending) == 0 {
		data = chunk
	} else {
		data = make([]byte, 0, len(p.pending)+len(chunk))
		data = append(data, p.pending...)
		data = append(data, chunk...)
		p.pending = nil
	}

	for i := 0; i < len(data); {
		if data[i] != 0x1b {
			i++
			continue
		}
		if i+1 >= len(data) {
			p.hold(data[i:])
			return events, replies
		}
		if data[i+1] != ']' {
			i++
			continue
		}

		end, termLen := findOSCTerminator(data, i+2)
		if end < 0 {
			p.hold(data[i:])
			return events, replies
		}
		body := data[i+2 : end]
		code, rest := splitOSCBody(body)
		switch code {
		case "7501":
			query, report, ok := ParseProgramStatusBody(rest)
			if !ok {
				break
			}
			if query {
				replies = append(replies, []byte(ProgramStatusQueryReply))
				break
			}
			events = append(events, programParsedEvent(report))
		case "0", "2":
			if len(rest) <= programBodyMax {
				title := rest
				events = append(events, parsedEvent{source: SourceTitle, title: &title})
			}
		}
		i = end + termLen
	}
	return events, replies
}

func (p *terminalParser) hold(suffix []byte) {
	if len(suffix) == 0 || len(suffix) > parserPendingMax {
		p.pending = nil
		return
	}
	p.pending = append(p.pending[:0], suffix...)
}

func findOSCTerminator(data []byte, start int) (end, length int) {
	for i := start; i < len(data); i++ {
		if data[i] == 0x07 {
			return i, 1
		}
		if data[i] == 0x1b {
			if i+1 >= len(data) {
				return -1, 0
			}
			if data[i+1] == '\\' {
				return i, 2
			}
		}
	}
	return -1, 0
}

func splitOSCBody(body []byte) (code, rest string) {
	text := string(body)
	if semicolon := strings.IndexByte(text, ';'); semicolon >= 0 {
		return text[:semicolon], text[semicolon+1:]
	}
	return text, ""
}

func programParsedEvent(report ProgramReport) parsedEvent {
	state := TerminalState(report.State)
	if report.State == ProgramBlocked {
		state = TerminalWaiting
	}
	return parsedEvent{
		source:     SourceProgram,
		state:      state,
		kind:       report.Kind,
		app:        report.App,
		compacting: report.Compacting,
	}
}
