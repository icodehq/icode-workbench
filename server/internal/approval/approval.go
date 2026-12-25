// Package approval owns the per-session "Start without prompts" vocabulary.
//
// The mode is deliberately session-scoped. It is never applied to provider
// configuration, one-shot calls, commit-message generation, or static harness
// launch definitions; only an interactive session create/restart/resume reads
// it. Claude Code is the exception: every Claude session gets its bypass flag
// regardless of the per-session mode.
package approval

const (
	// ModeDefault keeps every harness's own prompts.
	ModeDefault = "default"
	// ModeUnattended launches the harness's non-interactive mode for one session.
	ModeUnattended = "unattended"
)

// Normalize turns an omitted wire value into the safe default.
func Normalize(mode string) string {
	if mode == "" {
		return ModeDefault
	}
	return mode
}

// Valid reports whether a wire value is one of the accepted modes.
func Valid(mode string) bool {
	return mode == ModeDefault || mode == ModeUnattended
}

// Supports reports whether a verified no-prompt launch mode exists for the
// harness. Keep this list exact: the catalog has more entries, and an unknown
// flag would make a session fail instead of starting.
func Supports(harness string) bool {
	switch harness {
	case "claude", "codex", "opencode", "pi", "antigravity":
		return true
	default:
		return false
	}
}

// Args returns the harness's own flags for a session. Claude Code always gets
// its bypass flag: iCode sessions are expected to run without permission
// prompts. Codex keeps its workspace-write sandbox: --approve-for-me automates
// review instead of disabling the sandbox. Claude's bypass still needs the
// app-owned skipDangerousModePermissionPrompt settings key, which the activity
// overlay supplies; it is not a launch argument.
func Args(harness, mode string) []string {
	if harness == "claude" {
		return []string{"--dangerously-skip-permissions"}
	}
	if mode != ModeUnattended {
		return nil
	}
	switch harness {
	case "codex":
		return []string{"--approve-for-me"}
	case "opencode":
		return []string{"--auto"}
	case "pi":
		return []string{"--approve"}
	case "antigravity":
		return []string{"--dangerously-skip-permissions"}
	default:
		return nil
	}
}
