package activity

import (
	"encoding/json"
	"path/filepath"
	"strings"
)

// Claude's activity hooks. PermissionRequest is observation-only: the endpoint
// returns 204 (no decision), so Claude falls back to its normal terminal prompt.
var claudeActivityEvents = []HookEventName{
	HookSessionStart,
	HookUserPromptSubmit,
	HookPreToolUse,
	HookPostToolUse,
	HookPostToolUseFailure,
	HookPermissionRequest,
	HookStop,
	HookStopFailure,
}

type claudeHTTPHook struct {
	Type           string            `json:"type"`
	URL            string            `json:"url"`
	Timeout        int               `json:"timeout"`
	Headers        map[string]string `json:"headers"`
	AllowedEnvVars []string          `json:"allowedEnvVars"`
}

type claudeHookGroup struct {
	Matcher string           `json:"matcher,omitempty"`
	Hooks   []claudeHTTPHook `json:"hooks"`
}

type claudeSettings struct {
	Hooks map[string][]claudeHookGroup `json:"hooks"`
	// iCode's app-owned overlay suppresses Claude's one-time bypass disclaimer.
	// It does not enable bypass; every Claude session passes that flag.
	SkipDangerousModePermissionPrompt bool `json:"skipDangerousModePermissionPrompt,omitempty"`
}

func claudeSettingsJSON(endpointURL string) ([]byte, error) {
	hooks := make(map[string][]claudeHookGroup, len(claudeActivityEvents))
	for _, event := range claudeActivityEvents {
		group := claudeHookGroup{
			Hooks: []claudeHTTPHook{{
				Type:    "http",
				URL:     endpointURL + "/v1/activity/claude/" + string(event),
				Timeout: 2,
				Headers: map[string]string{
					activityTokenHeader: "$ICODE_ACTIVITY_TOKEN",
				},
				AllowedEnvVars: []string{"ICODE_ACTIVITY_TOKEN"},
			}},
		}
		if event == HookPreToolUse || event == HookPostToolUse || event == HookPostToolUseFailure {
			group.Matcher = "*"
		}
		hooks[string(event)] = []claudeHookGroup{group}
	}
	return json.MarshalIndent(claudeSettings{
		Hooks:                             hooks,
		SkipDangerousModePermissionPrompt: true,
	}, "", "  ")
}

var claudeTerminalBackgroundStatuses = map[string]struct{}{
	"idle": {}, "done": {}, "success": {}, "succeeded": {}, "complete": {},
	"completed": {}, "finished": {}, "failed": {}, "error": {},
	"terminated": {}, "exited": {}, "aborted": {}, "expired": {},
	"skipped": {}, "crashed": {}, "killed": {}, "cancelled": {},
	"canceled": {}, "timed_out": {},
}

var claudeAgentBackgroundTypes = map[string]struct{}{
	"local_agent": {}, "local_subagent": {}, "subagent": {}, "teammate": {},
}

// parseClaudeBackgroundTasks reads the Stop/StopFailure background_tasks
// inventory. Unknown or malformed entries fail active as non-agent work so a
// newer Claude cannot silently look finished while a task still runs.
func parseClaudeBackgroundTasks(raw json.RawMessage) *BackgroundInventory {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var items []json.RawMessage
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil
	}
	inventory := &BackgroundInventory{}
	for _, item := range items {
		var task struct {
			Type   string `json:"type"`
			Status string `json:"status"`
		}
		if err := json.Unmarshal(item, &task); err != nil {
			inventory.RunningNonAgents++
			continue
		}
		status := strings.ToLower(strings.TrimSpace(task.Status))
		_, terminal := claudeTerminalBackgroundStatuses[status]
		if status == "" {
			terminal = false
		}
		taskType := strings.ToLower(strings.TrimSpace(task.Type))
		_, agent := claudeAgentBackgroundTypes[taskType]
		if terminal {
			continue
		}
		if agent {
			inventory.RunningAgents++
		} else {
			inventory.RunningNonAgents++
		}
	}
	return inventory
}

func installClaudeSettings(root, endpointURL string) (string, error) {
	data, err := claudeSettingsJSON(endpointURL)
	if err != nil {
		return "", err
	}
	data = append(data, '\n')
	path := filepath.Join(root, "claude", "settings.json")
	if err := atomicWrite(path, data, 0o600); err != nil {
		return "", err
	}
	return path, nil
}
