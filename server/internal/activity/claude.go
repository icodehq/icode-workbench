package activity

import (
	"encoding/json"
	"path/filepath"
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
	// It does not enable bypass; only an unattended session passes that flag.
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
