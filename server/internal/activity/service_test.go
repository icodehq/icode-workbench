package activity

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func newService(t *testing.T, opts Options) *Service {
	t.Helper()
	if opts.Root == "" {
		opts.Root = t.TempDir()
	}
	if opts.ListenAddr == "" {
		opts.ListenAddr = "127.0.0.1:0"
	}
	service, err := New(opts)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := service.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = service.Close() })
	return service
}

func TestPrepareClaudeAndHookIngress(t *testing.T) {
	var mu sync.Mutex
	var transitions []Transition
	service := newService(t, Options{OnTransition: func(value Transition) {
		mu.Lock()
		transitions = append(transitions, value)
		mu.Unlock()
	}})
	prepared, err := service.Prepare(Spec{
		SessionID:     "ses_claude",
		IncarnationID: "inc_1",
		Harness:       "claude",
		Version:       "2.1.335",
		Capabilities:  Capabilities{Hook: true, Program: true, Title: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.Args) != 2 || prepared.Args[0] != "--settings" || prepared.Args[1] == "" {
		t.Fatalf("args = %v", prepared.Args)
	}
	tempDir := envValue(prepared.Env, "CLAUDE_CODE_TMPDIR")
	if tempDir == "" || !filepath.IsAbs(tempDir) {
		t.Fatalf("CLAUDE_CODE_TMPDIR = %q", tempDir)
	}
	if info, err := os.Stat(tempDir); err != nil || !info.IsDir() {
		t.Fatalf("CLAUDE_CODE_TMPDIR %q is not a directory: %v", tempDir, err)
	}
	token := envValue(prepared.Env, "ICODE_ACTIVITY_TOKEN")
	url := envValue(prepared.Env, "ICODE_ACTIVITY_URL")
	if token == "" || url == "" || prepared.Observer == nil {
		t.Fatalf("env/observer = %q %q %v", token, url, prepared.Observer != nil)
	}

	postHook(t, url, token, "PermissionRequest", map[string]any{
		"hook_event_name": "PermissionRequest",
		"session_id":      "claude-1",
		"tool_name":       "Bash",
	})
	got := service.Get("ses_claude")
	if got.State != StateWaiting || got.AttentionKind == nil || *got.AttentionKind != AttentionPermission || !got.Unread {
		t.Fatalf("permission activity = %+v", got)
	}
	postHook(t, url, token, "PostToolUse", map[string]any{
		"hook_event_name": "PostToolUse",
		"session_id":      "claude-1",
		"tool_name":       "Read",
		"tool_response":   map[string]any{"content": strings.Repeat("read output ", 8192)},
	})
	postHook(t, url, token, "PostToolUse", map[string]any{
		"hook_event_name": "PostToolUse",
		"session_id":      "claude-1",
		"tool_name":       "Bash",
		"tool_response":   map[string]any{"content": strings.Repeat("x", int(HookPayloadMaxBytes)+1024)},
	})
	postHook(t, url, token, "Stop", map[string]any{
		"hook_event_name": "Stop",
		"session_id":      "claude-1",
		"prompt_id":       "prompt-1",
	})
	got = service.Get("ses_claude")
	if got.State != StateIdle || got.Outcome == nil || *got.Outcome != OutcomeCompleted || !got.Unread {
		t.Fatalf("stop activity = %+v", got)
	}
	mu.Lock()
	count := len(transitions)
	mu.Unlock()
	// A duplicate delivery must not create another attention transition.
	postHook(t, url, token, "Stop", map[string]any{
		"hook_event_name": "Stop",
		"session_id":      "claude-1",
		"prompt_id":       "prompt-1",
	})
	mu.Lock()
	after := len(transitions)
	mu.Unlock()
	if after != count {
		t.Fatalf("duplicate Stop transitions = %d -> %d", count, after)
	}
	if !service.ClearUnread("ses_claude") {
		t.Fatal("ClearUnread returned false")
	}
	if service.Get("ses_claude").Unread {
		t.Fatal("unread not cleared")
	}
	_ = prepared.Close()
}

func TestTerminalTerminalOverridesRecentHook(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_term", IncarnationID: "inc_1", Harness: "claude",
		Capabilities: Capabilities{Hook: true, Program: true, Title: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	if got := service.ingestHook(HookEvent{
		Event: HookUserPromptSubmit, SessionID: "ses_term", IncarnationID: "inc_1",
	}); got != "accepted" {
		t.Fatalf("hook = %q", got)
	}
	if got := service.ingestTerminal(TerminalEvent{
		SessionID: "ses_term", Harness: "claude", IncarnationID: "inc_1",
		Source: SourceProgram, State: TerminalDone,
	}); got != "accepted" {
		t.Fatalf("terminal done = %q", got)
	}
	got := service.Get("ses_term")
	if got.State != StateIdle || got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("activity = %+v", got)
	}
}

func TestStaleIncarnationAndToken(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_stale", IncarnationID: "inc_1", Harness: "codex",
		Capabilities: Capabilities{Program: true, Title: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	if temp := envValue(prepared.Env, "CLAUDE_CODE_TMPDIR"); temp != "" {
		t.Fatalf("codex CLAUDE_CODE_TMPDIR = %q", temp)
	}
	if got := service.ingestTerminal(TerminalEvent{
		SessionID: "ses_stale", Harness: "codex", IncarnationID: "inc_old",
		Source: SourceProgram, State: TerminalWorking,
	}); got != "stale-incarnation" {
		t.Fatalf("stale result = %q", got)
	}
	url := envValue(prepared.Env, "ICODE_ACTIVITY_URL")
	response, err := http.Post(url+"/v1/activity/plugin", "application/json", bytes.NewReader([]byte(`{}`)))
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d", response.StatusCode)
	}
}

func TestPluginSnapshot(t *testing.T) {
	providerConfig := `{"provider":{"icode":{"options":{"apiKey":"sk-test-key"}}},"model":"icode/test"}`
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_open", IncarnationID: "inc_1", Harness: "opencode",
		Version: "1.19.6", Capabilities: Capabilities{Plugin: true},
		Env: []string{"OPENCODE_CONFIG_CONTENT=" + providerConfig},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	if config := envValue(prepared.Env, "OPENCODE_CONFIG_CONTENT"); config != providerConfig {
		t.Fatalf("provider config changed = %s", config)
	}
	tuiConfig := envValue(prepared.Env, "OPENCODE_TUI_CONFIG")
	if !strings.HasSuffix(tuiConfig, filepath.Join("opencode", "tui.json")) {
		t.Fatalf("TUI config = %q", tuiConfig)
	}
	if envValue(prepared.Env, "ICODE_OPENCODE_PLUGIN_API") != "" {
		t.Fatalf("legacy plugin API = %q", envValue(prepared.Env, "ICODE_OPENCODE_PLUGIN_API"))
	}
	url := envValue(prepared.Env, "ICODE_ACTIVITY_URL")
	token := envValue(prepared.Env, "ICODE_ACTIVITY_TOKEN")
	postPlugin(t, url, token, map[string]any{"state": "working", "prompt": "Fix it", "sentAt": 1000, "seq": 1})
	if got := service.Get("ses_open"); got.State != StateWorking || got.Source != SourcePlugin || value(got.Prompt) != "Fix it" {
		t.Fatalf("plugin working = %+v", got)
	}
	postPlugin(t, url, token, map[string]any{
		"state": "waiting", "kind": "permission", "toolName": "Bash", "sentAt": 1001, "seq": 2,
	})
	if got := service.Get("ses_open"); got.State != StateWaiting || got.AttentionKind == nil || *got.AttentionKind != AttentionPermission {
		t.Fatalf("plugin waiting = %+v", got)
	}
	postPlugin(t, url, token, map[string]any{"state": "done", "sentAt": 1002, "seq": 3})
	if got := service.Get("ses_open"); got.State != StateIdle || got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("plugin done = %+v", got)
	}
	postPlugin(t, url, token, map[string]any{"state": "working", "sharedServer": true, "sentAt": 1003, "seq": 4})
	if got := service.Get("ses_open"); got.State != StateIdle {
		t.Fatalf("shared server changed state: %+v", got)
	}
}

func postHook(t *testing.T, baseURL, token, event string, body map[string]any) {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodPost, baseURL+"/v1/activity/claude/"+event, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("content-type", "application/json")
	request.Header.Set(activityTokenHeader, token)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNoContent {
		t.Fatalf("hook status = %d", response.StatusCode)
	}
}

func postPlugin(t *testing.T, baseURL, token string, body map[string]any) {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodPost, baseURL+"/v1/activity/plugin", bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("content-type", "application/json")
	request.Header.Set(activityTokenHeader, token)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNoContent {
		t.Fatalf("plugin status = %d", response.StatusCode)
	}
}

func TestPrepareHarnessEnvAndVersionGates(t *testing.T) {
	service := newService(t, Options{})
	pi, err := service.Prepare(Spec{
		SessionID: "ses_pi", IncarnationID: "inc_1", Harness: "pi",
		Version: "1.7.0", Capabilities: Capabilities{Program: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer pi.Close()
	if envValue(pi.Env, "PI_PROGRAM_STATUS") != "1" || pi.Observer == nil || len(pi.Args) != 0 {
		t.Fatalf("pi prepared = %+v", pi)
	}

	oldClaude, err := service.Prepare(Spec{
		SessionID: "ses_old_claude", IncarnationID: "inc_2", Harness: "claude",
		Version: "2.1.62", Capabilities: Capabilities{Hook: true, Program: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer oldClaude.Close()
	if len(oldClaude.Args) != 0 {
		t.Fatalf("old Claude got hooks: %v", oldClaude.Args)
	}
	found := false
	for _, warning := range oldClaude.Warnings {
		if warning == "claude-http-hooks-require-2.1.63" {
			found = true
		}
	}
	if !found {
		t.Fatalf("old Claude warnings = %v", oldClaude.Warnings)
	}

	unknown, err := service.Prepare(Spec{
		SessionID: "ses_unknown_open", IncarnationID: "inc_3", Harness: "opencode",
		Version: "", Capabilities: Capabilities{Plugin: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer unknown.Close()
	if envValue(unknown.Env, "OPENCODE_TUI_CONFIG") == "" {
		t.Fatal("unknown OpenCode version did not install the TUI plugin")
	}
	if envValue(unknown.Env, "ICODE_OPENCODE_PLUGIN_API") != "" {
		t.Fatalf("legacy plugin API = %q", envValue(unknown.Env, "ICODE_OPENCODE_PLUGIN_API"))
	}
}

func TestBindIncarnationResetsActivity(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_bind", IncarnationID: "inc_1", Harness: "codex",
		Capabilities: Capabilities{Program: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	if got := service.ingestTerminal(TerminalEvent{
		SessionID: "ses_bind", Harness: "codex", IncarnationID: "inc_1",
		Source: SourceProgram, State: TerminalWorking,
	}); got != "accepted" {
		t.Fatalf("terminal = %q", got)
	}
	service.BindIncarnation("ses_bind", "inc_2")
	got := service.Get("ses_bind")
	if got.State != StateUnknown || got.Source != SourceNone {
		t.Fatalf("after bind = %+v", got)
	}
	if got := service.ingestTerminal(TerminalEvent{
		SessionID: "ses_bind", Harness: "codex", IncarnationID: "inc_1",
		Source: SourceProgram, State: TerminalWorking,
	}); got != "stale-incarnation" {
		t.Fatalf("old incarnation = %q", got)
	}
}

func TestInvalidatePluginActivity(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_plugin", IncarnationID: "inc_1", Harness: "opencode",
		Version: "1.19.6", Capabilities: Capabilities{Plugin: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	if got := service.ingestPlugin(PluginEvent{
		SessionID: "ses_plugin", IncarnationID: "inc_1", State: TerminalWorking, SentAt: 1,
	}); got != "accepted" {
		t.Fatalf("plugin = %q", got)
	}
	service.InvalidatePluginActivity()
	if got := service.Get("ses_plugin"); got.State != StateUnknown || got.Source != SourceNone {
		t.Fatalf("after invalidate = %+v", got)
	}
}

func TestStartInstallsAppOwnedAssets(t *testing.T) {
	root := t.TempDir()
	_ = newService(t, Options{Root: root})
	for _, relative := range []string{
		"claude/settings.json",
		"opencode/icode-opencode-status-tui.js",
		"opencode/tui.json",
	} {
		info, err := os.Stat(filepath.Join(root, relative))
		if err != nil {
			t.Fatalf("%s: %v", relative, err)
		}
		if info.IsDir() {
			t.Fatalf("%s is a directory", relative)
		}
	}
	settings, err := os.ReadFile(filepath.Join(root, "claude", "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(settings), `"skipDangerousModePermissionPrompt": true`) {
		t.Fatalf("Claude settings missing bypass disclaimer suppression: %s", settings)
	}
}

func TestClaudeStopHeldByBackgroundTasks(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_background", IncarnationID: "inc_1", Harness: "claude",
		Capabilities: Capabilities{Hook: true, Program: true, Title: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	token := envValue(prepared.Env, "ICODE_ACTIVITY_TOKEN")
	url := envValue(prepared.Env, "ICODE_ACTIVITY_URL")
	if token == "" || url == "" {
		t.Fatalf("env = %q %q", token, url)
	}
	postHook(t, url, token, "UserPromptSubmit", map[string]any{
		"hook_event_name": "UserPromptSubmit", "session_id": "claude-bg",
	})
	postHook(t, url, token, "Stop", map[string]any{
		"hook_event_name": "Stop", "session_id": "claude-bg",
		"background_tasks": []any{
			map[string]any{"id": "b1", "type": "shell", "status": "running"},
			map[string]any{"id": "a1", "type": "subagent", "status": "running"},
		},
	})
	got := service.Get("ses_background")
	if got.State != StateWorking || got.WorkingMode != "" || got.Unread ||
		got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("agent-held stop = %+v", got)
	}
	postHook(t, url, token, "Stop", map[string]any{
		"hook_event_name": "Stop", "session_id": "claude-bg",
		"background_tasks": []any{
			map[string]any{"id": "m1", "type": "monitor", "status": "running"},
		},
	})
	got = service.Get("ses_background")
	if got.State != StateWorking || got.WorkingMode != WorkingModeMonitoring || got.Unread {
		t.Fatalf("monitor-held stop = %+v", got)
	}
	if outcome := service.ingestTerminal(TerminalEvent{
		SessionID: "ses_background", Harness: "claude", IncarnationID: "inc_1",
		Source: SourceProgram, State: TerminalDone,
	}); outcome != "background-work" {
		t.Fatalf("terminal done while held = %q", outcome)
	}
	if got := service.Get("ses_background"); got.State != StateWorking || got.WorkingMode != WorkingModeMonitoring {
		t.Fatalf("after terminal done = %+v", got)
	}
	postHook(t, url, token, "Stop", map[string]any{
		"hook_event_name": "Stop", "session_id": "claude-bg",
		"background_tasks": []any{},
	})
	got = service.Get("ses_background")
	if got.State != StateIdle || got.WorkingMode != "" || !got.Unread ||
		got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("settled stop = %+v", got)
	}
}

func TestStaleStopPrompt(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_prompt", IncarnationID: "inc_1", Harness: "claude",
		Capabilities: Capabilities{Hook: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	prompt1 := "prompt-1"
	prompt2 := "prompt-2"
	service.ingestHook(HookEvent{
		Event: HookUserPromptSubmit, SessionID: "ses_prompt", IncarnationID: "inc_1", PromptID: &prompt1,
	})
	if got := service.ingestHook(HookEvent{
		Event: HookStop, SessionID: "ses_prompt", IncarnationID: "inc_1", PromptID: &prompt2,
	}); got != "stale" {
		t.Fatalf("stale stop = %q", got)
	}
	if got := service.Get("ses_prompt"); got.State != StateWorking {
		t.Fatalf("state after stale stop = %+v", got)
	}
}

func TestPiCompactionDoesNotCompleteTurn(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_pi_compact", IncarnationID: "inc_1", Harness: "pi",
		Capabilities: Capabilities{Program: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	ingest := func(state TerminalState, compacting bool) string {
		return service.ingestTerminal(TerminalEvent{
			SessionID: "ses_pi_compact", Harness: "pi", IncarnationID: "inc_1",
			Source: SourceProgram, State: state, Compacting: compacting,
		})
	}

	ingest(TerminalWorking, false)
	ingest(TerminalDone, false)
	if got := service.Get("ses_pi_compact"); got.State != StateIdle || got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("normal turn = %+v", got)
	}

	ingest(TerminalWorking, true)
	if got := service.Get("ses_pi_compact"); got.State != StateWorking {
		t.Fatalf("compaction working = %+v", got)
	}
	ingest(TerminalDone, false)
	final := service.Get("ses_pi_compact")
	if final.State != StateIdle || final.Outcome != nil || final.Unread {
		t.Fatalf("compaction settle = %+v", final)
	}

	ingest(TerminalWorking, false)
	ingest(TerminalDone, false)
	if got := service.Get("ses_pi_compact"); got.State != StateIdle || got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("turn after compaction = %+v", got)
	}
}

func TestPreparePreservesNilEnvInheritance(t *testing.T) {
	t.Setenv("ICODE_ACTIVITY_TEST_INHERITED", "kept")
	service := newService(t, Options{})
	inherited, err := service.Prepare(Spec{
		SessionID: "ses_env_inherit", IncarnationID: "inc_1", Harness: "claude",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer inherited.Close()
	if got := envValue(inherited.Env, "ICODE_ACTIVITY_TEST_INHERITED"); got != "kept" {
		t.Fatalf("nil Env dropped host PATH-like variables: inherited=%q", got)
	}
	if got := envValue(inherited.Env, "ICODE_SESSION_ID"); got != "ses_env_inherit" {
		t.Fatalf("ICODE_SESSION_ID = %q", got)
	}
	explicitEmpty, err := service.Prepare(Spec{
		SessionID: "ses_env_empty", IncarnationID: "inc_2", Harness: "claude",
		Env: []string{},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer explicitEmpty.Close()
	if got := envValue(explicitEmpty.Env, "ICODE_ACTIVITY_TEST_INHERITED"); got != "" {
		t.Fatalf("explicit empty Env inherited a host variable: %q", got)
	}
	if got := envValue(explicitEmpty.Env, "ICODE_SESSION_ID"); got != "ses_env_empty" {
		t.Fatalf("explicit empty Env ICODE_SESSION_ID = %q", got)
	}
}

func TestCodexIdleCompletesTurn(t *testing.T) {
	service := newService(t, Options{})
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_codex_idle", IncarnationID: "inc_1", Harness: "codex",
		Capabilities: Capabilities{Program: true, Title: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Close()
	service.ingestTerminal(TerminalEvent{SessionID: "ses_codex_idle", Harness: "codex", IncarnationID: "inc_1", Source: SourceProgram, State: TerminalWorking})
	service.ingestTerminal(TerminalEvent{SessionID: "ses_codex_idle", Harness: "codex", IncarnationID: "inc_1", Source: SourceTitle, State: TerminalIdle})
	if got := service.ingestTerminal(TerminalEvent{SessionID: "ses_codex_idle", Harness: "codex", IncarnationID: "inc_1", Source: SourceProgram, State: TerminalIdle}); got != "accepted" {
		t.Fatalf("idle = %q", got)
	}
	final := service.Get("ses_codex_idle")
	if final.State != StateIdle || final.Outcome == nil || *final.Outcome != OutcomeCompleted || !final.Unread {
		t.Fatalf("final = %+v", final)
	}
}
