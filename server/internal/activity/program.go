package activity

import (
	"encoding/base64"
	"regexp"
	"strings"
)

// ProgramStatusOSC is the Program Status Protocol number.
const ProgramStatusOSC = 7501

// ProgramStatusQueryReply advertises the states and kinds this activity layer
// consumes. It is written to the PTY when a program probes support.
const ProgramStatusQueryReply = "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\"

const (
	programBodyMax    = 4096
	programAppMax     = 64
	programMessageMax = 512
)

// ProgramReport is one root OSC 7501 report.
type ProgramReport struct {
	State ProgramState
	Kind  *ProgramKind
	App   *string
	// Compacting is true only for Pi's exact manual-compaction status message.
	// Dashboard consumers must not treat that working→done sequence as a turn.
	Compacting bool
}

// ProgramState is an OSC 7501 state before mapping blocked→waiting.
type ProgramState string

const (
	ProgramIdle    ProgramState = "idle"
	ProgramWorking ProgramState = "working"
	ProgramDone    ProgramState = "done"
	ProgramBlocked ProgramState = "blocked"
	ProgramError   ProgramState = "error"
)

func isProgramState(value string) bool {
	switch ProgramState(value) {
	case ProgramIdle, ProgramWorking, ProgramDone, ProgramBlocked, ProgramError:
		return true
	default:
		return false
	}
}

func isProgramKind(value string) bool {
	switch ProgramKind(value) {
	case ProgramPermission, ProgramQuestion, ProgramAuth:
		return true
	default:
		return false
	}
}

// ParseProgramStatusBody parses the body between "OSC 7501;" and its
// terminator. query is true for the capability probe. A false ok means the
// record is unusable and should be ignored.
func ParseProgramStatusBody(body string) (query bool, report ProgramReport, ok bool) {
	body = strings.TrimSpace(body)
	if body == "" || len(body) > programBodyMax {
		return false, ProgramReport{}, false
	}
	if body == "?" {
		return true, ProgramReport{}, true
	}

	var state ProgramState
	var kind *ProgramKind
	var app *string
	compacting := false
	child := false
	for _, pair := range strings.Split(body, ":") {
		equals := strings.IndexByte(pair, '=')
		if equals <= 0 {
			continue
		}
		key := strings.TrimSpace(pair[:equals])
		value := strings.TrimSpace(pair[equals+1:])
		switch key {
		case "id":
			if value != "" {
				child = true
			}
		case "state":
			if isProgramState(value) {
				state = ProgramState(value)
			}
		case "kind":
			if isProgramKind(value) {
				parsed := ProgramKind(value)
				kind = &parsed
			}
		case "app":
			if value != "" && len(value) <= programAppMax {
				copied := value
				app = &copied
			}
		case "msg":
			compacting = isCompactingMessage(value)
		}
	}
	if child || state == "" {
		return false, ProgramReport{}, false
	}
	return false, ProgramReport{State: state, Kind: kind, App: app, Compacting: compacting}, true
}

// isCompactingMessage decodes only Pi's fixed manual-compaction status message.
// The message itself is discarded; activity never retains or logs it.
func isCompactingMessage(value string) bool {
	if value == "" || len(value) > programMessageMax {
		return false
	}
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(value)
	}
	if err != nil {
		return false
	}
	return string(decoded) == "Compacting context"
}

var (
	brailleSpinner = regexp.MustCompile(`[\x{2800}-\x{28FF}]`)
	waitingTitle   = regexp.MustCompile(`(?i)action required|\bpermission (?:required|needed|request(?:ed)?)\b|\bwaiting for (?:you|input|approval)\b|do you want to|\(y/n\)`)
)

const claudeIdlePrefix = "✳"

// ClassifyTerminalTitle maps a terminal title to the one state a title can
// prove. Titles never prove a turn completed.
func ClassifyTerminalTitle(value string) (TerminalState, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", false
	}
	if waitingTitle.MatchString(value) {
		return TerminalWaiting, true
	}
	if brailleSpinner.MatchString(value) {
		return TerminalWorking, true
	}
	if strings.HasPrefix(value, claudeIdlePrefix) {
		return TerminalIdle, true
	}
	return "", false
}
