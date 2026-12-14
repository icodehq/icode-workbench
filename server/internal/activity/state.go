package activity

import "strings"

var userInputTools = map[string]struct{}{
	"askuserquestion":   {},
	"requestuserinput":  {},
	"askquestion":       {},
	"askpermission":     {},
	"requestpermission": {},
	"exitplanmode":      {},
}

// IsUserInputTool reports whether a tool name is an explicit request for user
// input rather than work.
func IsUserInputTool(name string) bool {
	var normalized strings.Builder
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			normalized.WriteRune(r)
		}
	}
	_, ok := userInputTools[normalized.String()]
	return ok
}

func applyHook(previous Activity, event HookEvent, now int64) Activity {
	next := previous
	next.Since = now
	next.Source = SourceHook
	next.WorkingMode = ""
	if event.Background != nil {
		next.BackgroundAgents = event.Background.RunningAgents
		next.BackgroundNonAgents = event.Background.RunningNonAgents
	}
	if event.ClaudeSessionID != nil {
		next.ClaudeSessionID = cloneStringPtr(event.ClaudeSessionID)
	}
	if event.PromptID != nil {
		next.PromptID = cloneStringPtr(event.PromptID)
	}

	switch event.Event {
	case HookSessionStart:
		next.State = StateIdle
		next.ToolName = nil
		next.Outcome = nil
		next.AttentionKind = nil
		next.BackgroundAgents = 0
		next.BackgroundNonAgents = 0
	case HookUserPromptSubmit:
		next.State = StateWorking
		next.ToolName = nil
		next.Outcome = nil
		next.Unread = false
		next.AttentionKind = nil
	case HookPreToolUse:
		if IsUserInputTool(value(event.ToolName)) {
			next.State = StateWaiting
			next.ToolName = capTool(event.ToolName)
			next.Outcome = nil
			next.Unread = true
			kind := AttentionQuestion
			next.AttentionKind = &kind
		} else {
			next.State = StateWorking
			next.ToolName = capTool(event.ToolName)
			next.Outcome = nil
			next.Unread = false
			next.AttentionKind = nil
		}
	case HookPostToolUse, HookPostToolUseFailure:
		next.State = StateWorking
		if event.ToolName != nil {
			next.ToolName = capTool(event.ToolName)
		}
		next.Outcome = nil
		next.Unread = false
		next.AttentionKind = nil
	case HookPermissionRequest:
		next.State = StateWaiting
		if event.ToolName != nil {
			next.ToolName = capTool(event.ToolName)
		}
		next.Outcome = nil
		next.Unread = true
		kind := AttentionPermission
		next.AttentionKind = &kind
	case HookStop:
		applyStopFollowingBackground(&next, OutcomeCompleted)
	case HookStopFailure:
		applyStopFollowingBackground(&next, OutcomeFailed)
	}
	return next
}

// applyStopFollowingBackground keeps a stopped main turn open while Claude's
// background_tasks inventory still lists live shells, monitors, or agents.
func applyStopFollowingBackground(next *Activity, outcome Outcome) {
	next.State = StateIdle
	next.ToolName = nil
	next.Outcome = outcomePtr(outcome)
	next.AttentionKind = nil
	if next.hasBackgroundWork() {
		next.State = StateWorking
		next.WorkingMode = next.backgroundWorkingMode()
		next.Unread = false
		return
	}
	next.Unread = true
}

func applyTerminal(previous Activity, event TerminalEvent, now int64) Activity {
	next := previous
	next.Since = now
	next.Source = event.Source
	next.WorkingMode = ""
	next.AttentionKind = nil

	if event.Source == SourceTitle {
		switch event.State {
		case TerminalWorking:
			if previous.State == StateWaiting {
				return previous
			}
			next.State = StateWorking
			next.ToolName = nil
			next.Outcome = nil
		case TerminalWaiting:
			next.State = StateWaiting
			next.ToolName = nil
			next.Outcome = nil
			next.Unread = true
		case TerminalIdle:
			if previous.State != StateWorking {
				return previous
			}
			next.State = StateIdle
			next.ToolName = nil
			next.Outcome = nil
		default:
			return previous
		}
		return next
	}

	switch event.State {
	case TerminalWorking:
		if previous.State == StateWaiting {
			return previous
		}
		next.State = StateWorking
		next.ToolName = nil
		next.Outcome = nil
		next.Unread = false
	case TerminalWaiting:
		next.State = StateWaiting
		next.ToolName = nil
		next.Outcome = nil
		next.Unread = true
		if event.Kind != nil {
			switch *event.Kind {
			case ProgramPermission:
				kind := AttentionPermission
				next.AttentionKind = &kind
			case ProgramQuestion:
				kind := AttentionQuestion
				next.AttentionKind = &kind
			}
		}
	case TerminalDone:
		next.State = StateIdle
		next.ToolName = nil
		next.Outcome = outcomePtr(OutcomeCompleted)
		next.Unread = true
	case TerminalError:
		next.State = StateIdle
		next.ToolName = nil
		next.Outcome = outcomePtr(OutcomeFailed)
		next.Unread = true
	case TerminalIdle:
		next.State = StateIdle
		next.ToolName = nil
		next.Outcome = nil
		next.Unread = false
	default:
		return previous
	}
	return next
}

func applyPlugin(previous Activity, event PluginEvent, now int64) Activity {
	next := previous
	next.Since = now
	next.Source = SourcePlugin
	next.WorkingMode = ""
	next.AttentionKind = nil
	subagents := normalizePluginSubagents(event.Subagents)
	childWaiting := false
	childWorking := false
	for _, child := range subagents {
		switch child.State {
		case SubagentWaiting:
			childWaiting = true
		case SubagentWorking:
			childWorking = true
		}
	}

	state := StateIdle
	var outcome *Outcome
	unread := previous.Unread
	switch {
	case event.State == TerminalWaiting || childWaiting:
		state = StateWaiting
		unread = true
	case event.State == TerminalWorking || childWorking:
		state = StateWorking
		unread = false
	case event.State == TerminalDone:
		state = StateIdle
		outcome = outcomePtr(OutcomeCompleted)
		unread = true
	case event.State == TerminalError:
		state = StateIdle
		outcome = outcomePtr(OutcomeFailed)
		unread = true
	default:
		state = StateIdle
		if previous.State == StateIdle {
			outcome = cloneOutcomePtr(previous.Outcome)
			unread = previous.Unread
		}
	}

	next.State = state
	next.ToolName = nil
	if event.ToolName != nil {
		next.ToolName = capTool(event.ToolName)
	}
	next.Since = now
	next.Unread = unread
	next.Outcome = outcome
	next.Source = SourcePlugin
	next.AttentionKind = nil
	if state == StateWaiting {
		next.AttentionKind = normalizeAttention(event.Kind)
		if next.AttentionKind == nil {
			for _, child := range subagents {
				if child.State == SubagentWaiting && child.Kind != nil {
					next.AttentionKind = cloneAttentionPtr(child.Kind)
					break
				}
			}
		}
	}
	if event.Prompt.Set {
		if event.Prompt.Value == nil {
			next.Prompt = nil
		} else {
			next.Prompt = capText(*event.Prompt.Value)
		}
	}
	if event.Message.Set {
		if event.Message.Value == nil {
			next.Message = nil
		} else {
			next.Message = capText(*event.Message.Value)
		}
	}
	next.Subagents = subagents
	return next
}

func normalizePluginSubagents(values []PluginSubagent) []Subagent {
	if len(values) == 0 {
		return []Subagent{}
	}
	if len(values) > PluginSubagentsMax {
		values = values[:PluginSubagentsMax]
	}
	out := make([]Subagent, 0, len(values))
	for _, value := range values {
		if value.ID == "" || value.Label == "" {
			continue
		}
		out = append(out, Subagent{
			ID:       value.ID,
			Label:    capLabel(value.Label),
			State:    value.State,
			ToolName: capTool(value.ToolName),
			Kind:     normalizeAttention(value.Kind),
		})
	}
	return out
}

func capLabel(value string) string {
	if len([]rune(value)) > 160 {
		return string([]rune(value)[:160])
	}
	return value
}

func sameActivity(left, right Activity) bool {
	if left.State != right.State ||
		left.WorkingMode != right.WorkingMode ||
		left.BackgroundAgents != right.BackgroundAgents ||
		left.BackgroundNonAgents != right.BackgroundNonAgents ||
		left.Unread != right.Unread ||
		left.Source != right.Source ||
		!sameStringPtr(left.ToolName, right.ToolName) ||
		!sameOutcomePtr(left.Outcome, right.Outcome) ||
		!sameStringPtr(left.Prompt, right.Prompt) ||
		!sameStringPtr(left.Message, right.Message) ||
		!sameAttentionPtr(left.AttentionKind, right.AttentionKind) ||
		!sameStringPtr(left.PromptID, right.PromptID) ||
		!sameSubagents(left.Subagents, right.Subagents) {
		return false
	}
	return true
}

func sameStringPtr(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func sameOutcomePtr(left, right *Outcome) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func sameAttentionPtr(left, right *AttentionKind) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func sameSubagents(left, right []Subagent) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		a, b := left[i], right[i]
		if a.ID != b.ID || a.Label != b.Label || a.State != b.State ||
			!sameStringPtr(a.ToolName, b.ToolName) ||
			!sameAttentionPtr(a.Kind, b.Kind) {
			return false
		}
	}
	return true
}

func value(ptr *string) string {
	if ptr == nil {
		return ""
	}
	return *ptr
}

func outcomePtr(value Outcome) *Outcome {
	out := value
	return &out
}
