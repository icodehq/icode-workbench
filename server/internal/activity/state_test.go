package activity

import "testing"

func strPtr(value string) *string { return &value }

func TestHookMapping(t *testing.T) {
	tests := []struct {
		name      string
		event     HookEvent
		state     State
		tool      string
		unread    bool
		outcome   Outcome
		attention AttentionKind
	}{
		{name: "session start", event: HookEvent{Event: HookSessionStart}, state: StateIdle},
		{name: "prompt", event: HookEvent{Event: HookUserPromptSubmit}, state: StateWorking},
		{name: "tool", event: HookEvent{Event: HookPreToolUse, ToolName: strPtr("Bash")}, state: StateWorking, tool: "Bash"},
		{name: "tool done", event: HookEvent{Event: HookPostToolUse, ToolName: strPtr("Bash")}, state: StateWorking, tool: "Bash"},
		{name: "tool failed", event: HookEvent{Event: HookPostToolUseFailure, ToolName: strPtr("Bash")}, state: StateWorking, tool: "Bash"},
		{name: "permission", event: HookEvent{Event: HookPermissionRequest}, state: StateWaiting, unread: true, attention: AttentionPermission},
		{name: "stop", event: HookEvent{Event: HookStop}, state: StateIdle, unread: true, outcome: OutcomeCompleted},
		{name: "stop failure", event: HookEvent{Event: HookStopFailure}, state: StateIdle, unread: true, outcome: OutcomeFailed},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := applyHook(unknownActivity(1), tc.event, 2)
			if got.State != tc.state {
				t.Fatalf("state = %q, want %q", got.State, tc.state)
			}
			if value(got.ToolName) != tc.tool {
				t.Errorf("tool = %q, want %q", value(got.ToolName), tc.tool)
			}
			if got.Unread != tc.unread {
				t.Errorf("unread = %v, want %v", got.Unread, tc.unread)
			}
			if tc.outcome == "" {
				if got.Outcome != nil {
					t.Errorf("outcome = %q, want nil", *got.Outcome)
				}
			} else if got.Outcome == nil || *got.Outcome != tc.outcome {
				t.Errorf("outcome = %v, want %q", got.Outcome, tc.outcome)
			}
			if tc.attention == "" {
				if got.AttentionKind != nil {
					t.Errorf("attention = %q, want nil", *got.AttentionKind)
				}
			} else if got.AttentionKind == nil || *got.AttentionKind != tc.attention {
				t.Errorf("attention = %v, want %q", got.AttentionKind, tc.attention)
			}
		})
	}
}

func TestUserInputTools(t *testing.T) {
	for _, name := range []string{"AskUserQuestion", "ExitPlanMode", "ask_user_question", "request_permission"} {
		got := applyHook(unknownActivity(1), HookEvent{Event: HookPreToolUse, ToolName: &name}, 2)
		if got.State != StateWaiting || got.AttentionKind == nil || *got.AttentionKind != AttentionQuestion {
			t.Errorf("%s -> state=%q attention=%v", name, got.State, got.AttentionKind)
		}
	}
	if IsUserInputTool("Bash") {
		t.Error("Bash classified as user input")
	}
}

func TestTerminalMapping(t *testing.T) {
	base := unknownActivity(1)
	working := applyTerminal(base, TerminalEvent{Source: SourceProgram, State: TerminalWorking}, 2)
	if working.State != StateWorking {
		t.Fatalf("working = %q", working.State)
	}
	kind := ProgramPermission
	waiting := applyTerminal(working, TerminalEvent{Source: SourceProgram, State: TerminalWaiting, Kind: &kind}, 3)
	if waiting.State != StateWaiting || waiting.AttentionKind == nil || *waiting.AttentionKind != AttentionPermission {
		t.Fatalf("waiting = %+v", waiting)
	}
	done := applyTerminal(working, TerminalEvent{Source: SourceProgram, State: TerminalDone}, 3)
	if done.State != StateIdle || done.Outcome == nil || *done.Outcome != OutcomeCompleted {
		t.Fatalf("done = %+v", done)
	}
	failed := applyTerminal(working, TerminalEvent{Source: SourceProgram, State: TerminalError}, 3)
	if failed.State != StateIdle || failed.Outcome == nil || *failed.Outcome != OutcomeFailed {
		t.Fatalf("failed = %+v", failed)
	}
	idle := applyTerminal(working, TerminalEvent{Source: SourceProgram, State: TerminalIdle}, 3)
	if idle.State != StateIdle || idle.Outcome != nil || idle.Unread {
		t.Fatalf("idle = %+v", idle)
	}
	if got := applyTerminal(waiting, TerminalEvent{Source: SourceProgram, State: TerminalWorking}, 4); got.State != StateWaiting {
		t.Fatalf("working cleared waiting: %+v", got)
	}
}

func TestTitleNeverCompletes(t *testing.T) {
	working := applyTerminal(unknownActivity(1), TerminalEvent{Source: SourceTitle, State: TerminalWorking}, 2)
	idle := applyTerminal(working, TerminalEvent{Source: SourceTitle, State: TerminalIdle}, 3)
	if idle.State != StateIdle || idle.Outcome != nil {
		t.Fatalf("title idle = %+v", idle)
	}
	if got := applyTerminal(working, TerminalEvent{Source: SourceTitle, State: TerminalDone}, 3); got.State != StateWorking {
		t.Fatalf("title done changed state: %+v", got)
	}
}

func TestPluginAggregation(t *testing.T) {
	base := unknownActivity(1)
	working := applyPlugin(base, PluginEvent{State: TerminalWorking, Prompt: OptionalText{Set: true, Value: strPtr("Fix it")}}, 2)
	if working.State != StateWorking || value(working.Prompt) != "Fix it" {
		t.Fatalf("working = %+v", working)
	}
	waiting := applyPlugin(working, PluginEvent{
		State: TerminalWaiting,
		Kind:  attentionPtr(AttentionPermission),
		Subagents: []PluginSubagent{{
			ID: "child", Label: "Reviewer", State: SubagentWaiting,
			Kind: attentionPtr(AttentionQuestion),
		}},
	}, 3)
	if waiting.State != StateWaiting || waiting.AttentionKind == nil || *waiting.AttentionKind != AttentionPermission || len(waiting.Subagents) != 1 {
		t.Fatalf("waiting = %+v", waiting)
	}
	done := applyPlugin(waiting, PluginEvent{State: TerminalDone}, 4)
	if done.State != StateIdle || done.Outcome == nil || *done.Outcome != OutcomeCompleted {
		t.Fatalf("done = %+v", done)
	}
	neutral := applyPlugin(done, PluginEvent{State: TerminalIdle}, 5)
	if neutral.State != StateIdle || neutral.Outcome == nil || *neutral.Outcome != OutcomeCompleted || !neutral.Unread {
		t.Fatalf("neutral idle erased verdict: %+v", neutral)
	}
	cleared := applyPlugin(neutral, PluginEvent{
		State:  TerminalIdle,
		Prompt: OptionalText{Set: true},
	}, 6)
	if cleared.Prompt != nil {
		t.Fatalf("explicit null did not clear prompt: %+v", cleared)
	}
}

func TestSameActivityIgnoresSince(t *testing.T) {
	left := unknownActivity(1)
	right := left
	right.Since = 99
	if !sameActivity(left, right) {
		t.Fatal("sameActivity compared Since")
	}
	right.State = StateWorking
	if sameActivity(left, right) {
		t.Fatal("sameActivity missed state")
	}
}

func attentionPtr(value AttentionKind) *AttentionKind { return &value }
