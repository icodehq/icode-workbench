package activity

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestClaudeSettingsJSON(t *testing.T) {
	data, err := claudeSettingsJSON("http://127.0.0.1:1234")
	if err != nil {
		t.Fatal(err)
	}
	var parsed claudeSettings
	if err := json.Unmarshal(data, &parsed); err != nil {
		t.Fatal(err)
	}
	for _, event := range claudeActivityEvents {
		groups, ok := parsed.Hooks[string(event)]
		if !ok || len(groups) != 1 || len(groups[0].Hooks) != 1 {
			t.Fatalf("%s hooks = %#v", event, groups)
		}
		hook := groups[0].Hooks[0]
		if hook.Type != "http" || hook.Timeout != 2 ||
			hook.URL != "http://127.0.0.1:1234/v1/activity/claude/"+string(event) {
			t.Fatalf("%s hook = %+v", event, hook)
		}
		if hook.Headers[activityTokenHeader] != "$ICODE_ACTIVITY_TOKEN" ||
			len(hook.AllowedEnvVars) != 1 || hook.AllowedEnvVars[0] != "ICODE_ACTIVITY_TOKEN" {
			t.Fatalf("%s auth = %#v", event, hook.Headers)
		}
		if event == HookPreToolUse || event == HookPostToolUse || event == HookPostToolUseFailure {
			if groups[0].Matcher != "*" {
				t.Fatalf("%s matcher = %q", event, groups[0].Matcher)
			}
		} else if groups[0].Matcher != "" {
			t.Fatalf("%s unexpected matcher %q", event, groups[0].Matcher)
		}
	}
}

func TestParseClaudeBackgroundTasks(t *testing.T) {
	if parseClaudeBackgroundTasks(nil) != nil || parseClaudeBackgroundTasks(json.RawMessage("null")) != nil {
		t.Fatal("absent inventory should be nil")
	}
	empty := parseClaudeBackgroundTasks(json.RawMessage(`[]`))
	if empty == nil || empty.RunningAgents != 0 || empty.RunningNonAgents != 0 {
		t.Fatalf("empty inventory = %+v", empty)
	}
	inventory := parseClaudeBackgroundTasks(json.RawMessage(`[
		{"id":"b1","type":"shell","status":"running","command":"sleep 60"},
		{"id":"m1","type":"monitor","status":"running"},
		{"id":"a1","type":"subagent","status":"running"},
		{"id":"a2","type":"subagent","status":"completed"},
		{"id":"x1","type":"future_task","status":"mystery"},
		"malformed"
	]`))
	if inventory == nil || inventory.RunningAgents != 1 || inventory.RunningNonAgents != 4 {
		t.Fatalf("inventory = %+v", inventory)
	}
}

func TestInstallClaudeSettings(t *testing.T) {
	root := t.TempDir()
	path, err := installClaudeSettings(root, "http://127.0.0.1:1")
	if err != nil {
		t.Fatal(err)
	}
	if path != filepath.Join(root, "claude", "settings.json") {
		t.Fatalf("path = %q", path)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("mode = %o", info.Mode().Perm())
	}
}
