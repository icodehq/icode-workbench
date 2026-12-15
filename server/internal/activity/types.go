package activity

import (
	"strings"
	"time"
)

// State is the agent activity state shown to clients. It is deliberately
// separate from ptyx's lifecycle state: activity answers "what is the agent
// doing", not "is the process alive".
type State string

const (
	StateUnknown State = "unknown"
	StateIdle    State = "idle"
	StateWorking State = "working"
	StateWaiting State = "waiting"
)

// WorkingMode qualifies a working state by what keeps it live.
type WorkingMode string

const (
	// WorkingModeMonitoring means the turn ended but background shells or
	// monitors still run.
	WorkingModeMonitoring WorkingMode = "monitoring"
)

// Outcome is the verdict of a finished turn.
type Outcome string

const (
	OutcomeCompleted Outcome = "completed"
	OutcomeFailed    Outcome = "failed"
)

// Source identifies the evidence class that produced the current state.
type Source string

const (
	SourceHook    Source = "hook"
	SourceProgram Source = "program"
	SourceTitle   Source = "title"
	SourcePlugin  Source = "plugin"
	SourceChat    Source = "chat"
	SourceNone    Source = "none"
)

// AttentionKind explains why a session is waiting.
type AttentionKind string

const (
	AttentionPermission AttentionKind = "permission"
	AttentionQuestion   AttentionKind = "question"
)

// SubagentState is one OpenCode child-session state.
type SubagentState string

const (
	SubagentWorking SubagentState = "working"
	SubagentWaiting SubagentState = "waiting"
	SubagentIdle    SubagentState = "idle"
	SubagentDone    SubagentState = "done"
)

const (
	// HookPayloadMaxBytes is the hook ingress body budget.
	HookPayloadMaxBytes = 1 << 20
	// PluginPayloadMaxBytes is the OpenCode snapshot budget.
	PluginPayloadMaxBytes = 64 << 10
	// EventSkew is how much delivery jitter the service accepts before treating
	// an event as stale.
	EventSkew = 250 * time.Millisecond
	// HookSeniority is the window in which hook evidence wins over terminal
	// working/title evidence.
	HookSeniority = 120 * time.Second
	// PluginTextMax is the in-memory preview cap.
	PluginTextMax = 4000
	// PluginSubagentsMax is the child snapshot cap.
	PluginSubagentsMax = 32
)

// Capabilities mirrors harness.Capabilities for the activity sources the caller
// wants to consume. The session service copies the harness flags in; activity
// does not import harness.
type Capabilities struct {
	Hook    bool
	Program bool
	Title   bool
	Plugin  bool
}

// Spec is one session's activity identity and launch environment.
type Spec struct {
	SessionID     string
	IncarnationID string
	Harness       string
	Version       string
	Capabilities  Capabilities
	// Env is the already-composed child environment (provider and host env).
	// It may contain provider secrets; Prepare copies it and never logs it.
	Env []string
}

// Prepared is the activity contribution to a session launch.
type Prepared struct {
	Args     []string
	Env      []string
	Observer *Observer
	Close    func() error
	Warnings []string
}

// Subagent is one child agent reported by the managed OpenCode TUI plugin.
type Subagent struct {
	ID       string         `json:"id"`
	Label    string         `json:"label"`
	State    SubagentState  `json:"state"`
	ToolName *string        `json:"toolName"`
	Kind     *AttentionKind `json:"kind"`
}

// Summary is the client-facing activity shape. It matches the existing shared
// wire contract.
type Summary struct {
	State         State          `json:"state"`
	WorkingMode   WorkingMode    `json:"workingMode,omitempty"`
	ToolName      *string        `json:"toolName"`
	Unread        bool           `json:"unread"`
	Outcome       *Outcome       `json:"outcome"`
	Since         int64          `json:"since"`
	Source        Source         `json:"source"`
	Prompt        *string        `json:"prompt"`
	Message       *string        `json:"message"`
	AttentionKind *AttentionKind `json:"attentionKind"`
	Subagents     []Subagent     `json:"subagents"`
}

// Transition is emitted after an accepted state change.
type Transition struct {
	SessionID        string
	IncarnationID    string
	Previous         Summary
	Next             Summary
	HarnessSessionID string
	Attention        string // "done", "waiting", or ""
}

// ChatUpdate is one structured-chat activity transition.
type ChatUpdate struct {
	SessionID           string
	IncarnationID       string
	Harness             string
	State               TerminalState
	Kind                *ProgramKind
	ToolName            *string
	Prompt              *string
	Message             *string
	Unread              bool
	Outcome             *Outcome
	BackgroundAgents    int
	BackgroundNonAgents int
}

// Snapshot is one session's current summary.
type Snapshot struct {
	SessionID string  `json:"sessionId"`
	Activity  Summary `json:"activity"`
}

// Activity is the internal, richer state. ClaudeSessionID and PromptID are for
// resume/ordering and never appear in Summary.
type Activity struct {
	State           State
	WorkingMode     WorkingMode
	ToolName        *string
	Since           int64
	Unread          bool
	Outcome         *Outcome
	Source          Source
	ClaudeSessionID *string
	PromptID        *string
	Prompt          *string
	Message         *string
	AttentionKind   *AttentionKind
	Subagents       []Subagent
	// Live Claude background work reported by the latest Stop inventory.
	BackgroundAgents    int
	BackgroundNonAgents int
}

func (a Activity) hasBackgroundWork() bool {
	return a.BackgroundAgents > 0 || a.BackgroundNonAgents > 0
}

// backgroundWorkingMode follows Claude's split: running background agents are
// ordinary working state; only shells and monitors are monitoring.
func (a Activity) backgroundWorkingMode() WorkingMode {
	if a.BackgroundAgents > 0 {
		return ""
	}
	if a.BackgroundNonAgents > 0 {
		return WorkingModeMonitoring
	}
	return ""
}

// HookEventName is one Claude activity hook.
type HookEventName string

const (
	HookSessionStart       HookEventName = "SessionStart"
	HookUserPromptSubmit   HookEventName = "UserPromptSubmit"
	HookPreToolUse         HookEventName = "PreToolUse"
	HookPostToolUse        HookEventName = "PostToolUse"
	HookPostToolUseFailure HookEventName = "PostToolUseFailure"
	HookPermissionRequest  HookEventName = "PermissionRequest"
	HookStop               HookEventName = "Stop"
	HookStopFailure        HookEventName = "StopFailure"
)

// BackgroundInventory is the running Claude background task roster carried by
// a hook payload's background_tasks array. Nil means the hook omitted it.
type BackgroundInventory struct {
	RunningAgents    int
	RunningNonAgents int
}

// HookEvent is a normalized Claude hook observation.
type HookEvent struct {
	Event           HookEventName
	SessionID       string
	IncarnationID   string
	ClaudeSessionID *string
	PromptID        *string
	ToolName        *string
	Background      *BackgroundInventory
	SentAt          int64
}

// ProgramKind is an OSC 7501 blocked reason.
type ProgramKind string

const (
	ProgramPermission ProgramKind = "permission"
	ProgramQuestion   ProgramKind = "question"
	ProgramAuth       ProgramKind = "auth"
)

// TerminalState is one OSC 7501/title evidence state.
type TerminalState string

const (
	TerminalWorking TerminalState = "working"
	TerminalWaiting TerminalState = "waiting"
	TerminalIdle    TerminalState = "idle"
	TerminalDone    TerminalState = "done"
	TerminalError   TerminalState = "error"
)

// TerminalEvent is one piece of in-band terminal evidence.
type TerminalEvent struct {
	SessionID     string
	Harness       string
	IncarnationID string
	Source        Source
	State         TerminalState
	Kind          *ProgramKind
	App           *string
	Title         *string
	// Compacting marks Pi's manual context compaction, which reports
	// working→done without being a user turn.
	Compacting bool
	Message    *string
	Seq        uint64
}

// PluginSubagent is one child in an OpenCode snapshot.
type PluginSubagent struct {
	ID       string
	Label    string
	State    SubagentState
	ToolName *string
	Kind     *AttentionKind
}

// OptionalText distinguishes an absent JSON field from an explicit null.
type OptionalText struct {
	Set   bool
	Value *string
}

// PluginEvent is a full OpenCode snapshot.
type PluginEvent struct {
	SessionID     string
	Harness       string
	IncarnationID string
	State         TerminalState
	Kind          *AttentionKind
	ToolName      *string
	Prompt        OptionalText
	Message       OptionalText
	Subagents     []PluginSubagent
	SharedServer  bool
	SentAt        int64
	Seq           uint64
}

// Reject is a reason-only rejection notice. It never contains a payload.
type Reject struct {
	Reason    string
	SessionID string
	Harness   string
	Event     string
}

var hookEvents = map[HookEventName]struct{}{
	HookSessionStart:       {},
	HookUserPromptSubmit:   {},
	HookPreToolUse:         {},
	HookPostToolUse:        {},
	HookPostToolUseFailure: {},
	HookPermissionRequest:  {},
	HookStop:               {},
	HookStopFailure:        {},
}

// KnownHookEvent reports whether the ingress should accept a Claude hook name.
func KnownHookEvent(name string) bool {
	_, ok := hookEvents[HookEventName(name)]
	return ok
}

func unknownActivity(now int64) Activity {
	return Activity{
		State:     StateUnknown,
		Since:     now,
		Source:    SourceNone,
		Subagents: []Subagent{},
	}
}

func (a Activity) summary() Summary {
	return Summary{
		State:         a.State,
		WorkingMode:   a.WorkingMode,
		ToolName:      cloneStringPtr(a.ToolName),
		Unread:        a.Unread,
		Outcome:       cloneOutcomePtr(a.Outcome),
		Since:         a.Since,
		Source:        a.Source,
		Prompt:        cloneStringPtr(a.Prompt),
		Message:       cloneStringPtr(a.Message),
		AttentionKind: cloneAttentionPtr(a.AttentionKind),
		Subagents:     cloneSubagents(a.Subagents),
	}
}

func cloneStringPtr(value *string) *string {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func cloneOutcomePtr(value *Outcome) *Outcome {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func cloneAttentionPtr(value *AttentionKind) *AttentionKind {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func cloneSubagents(values []Subagent) []Subagent {
	out := make([]Subagent, len(values))
	for i, value := range values {
		out[i] = Subagent{
			ID:       value.ID,
			Label:    value.Label,
			State:    value.State,
			ToolName: cloneStringPtr(value.ToolName),
			Kind:     cloneAttentionPtr(value.Kind),
		}
	}
	return out
}

func capText(value string) *string {
	if len([]rune(value)) > PluginTextMax {
		value = string([]rune(value)[:PluginTextMax])
	}
	out := value
	return &out
}

func capTool(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	if len(trimmed) > 64 {
		trimmed = trimmed[:64]
	}
	return &trimmed
}

func normalizeAttention(value *AttentionKind) *AttentionKind {
	if value == nil {
		return nil
	}
	switch *value {
	case AttentionPermission, AttentionQuestion:
		out := *value
		return &out
	default:
		return nil
	}
}
