package harness

import (
	"reflect"
	"testing"
)

var expectedCatalogIDs = []string{
	"claude", "openclaude", "codex", "grok", "copilot", "opencode2", "opencode", "mimo-code", "ante", "trae",
	"muse", "dsh", "qoder", "qoder-cn", "zcode", "pi", "omp", "prime-agent", "gemini", "antigravity",
	"aider", "goose", "amp", "kilo", "kiro", "crush", "aug", "autohand", "cline", "codebuff",
	"freebuff", "command-code", "continue", "cursor", "droid", "kimi", "mistral-vibe", "qwen-code", "rovo", "hermes",
	"devin", "openclaw", "codebuddy", "jcode", "shell",
}

func TestCatalogOrderAndShape(t *testing.T) {
	defs := Definitions()
	if len(defs) != 45 {
		t.Fatalf("Definitions() length = %d, want 45", len(defs))
	}
	if len(expectedCatalogIDs) != len(defs) {
		t.Fatalf("expected ID table length = %d, want %d", len(expectedCatalogIDs), len(defs))
	}
	seen := make(map[string]bool, len(defs))
	groups := map[string]int{}
	for i, def := range defs {
		if def.ID != expectedCatalogIDs[i] {
			t.Errorf("definition %d ID = %q, want %q", i, def.ID, expectedCatalogIDs[i])
		}
		if seen[def.ID] {
			t.Errorf("duplicate ID %q", def.ID)
		}
		seen[def.ID] = true
		groups[def.Group]++
		if err := validateDefinition(def); err != nil {
			t.Errorf("definition %q does not validate: %v", def.ID, err)
		}
		if def.UserShell && def.ID != "shell" {
			t.Errorf("definition %q is UserShell; only shell may be", def.ID)
		}
		if def.ID == "shell" && !def.UserShell {
			t.Errorf("shell is not UserShell")
		}
	}
	if groups[groupPrimary] != 20 || groups[groupSecondary] != 24 || groups[groupTerminal] != 1 {
		t.Errorf("group counts = %v, want primary 20 secondary 24 terminal 1", groups)
	}
	if defs[0].ID != "claude" || defs[len(defs)-1].ID != "shell" {
		t.Errorf("catalog endpoints = %q..%q, want claude..shell", defs[0].ID, defs[len(defs)-1].ID)
	}
}

func TestCatalogSpecialEntries(t *testing.T) {
	tests := []struct {
		id           string
		label        string
		group        string
		executable   string
		aliases      []string
		requires     []string
		launchArgs   []string
		searchTerms  []string
		resumeArgs   []string
		fallbackArgs []string
	}{
		{
			id: "dsh", label: "DeepSeek Harness", group: groupPrimary, executable: "dsh-tui",
			aliases: []string{"dst"}, requires: []string{"dsh"}, launchArgs: []string{"."},
			searchTerms: []string{"deepseek", "dsh", "dst", "deepseek harness"},
			resumeArgs:  []string{"--backend=dsh", "--resume", "$TOKEN"},
		},
		{
			id: "kiro", label: "Kiro", group: groupSecondary, executable: "kiro-cli",
			launchArgs: []string{"chat", "--tui"}, resumeArgs: []string{"--resume-id", "$TOKEN"},
		},
		{
			id: "rovo", label: "Rovo Dev", group: groupSecondary, executable: "acli",
			launchArgs: []string{"rovodev", "run"},
		},
		{
			id: "hermes", label: "Hermes", group: groupSecondary, executable: "hermes",
			launchArgs: []string{"--tui"}, resumeArgs: []string{"--resume", "$TOKEN"},
		},
		{
			id: "opencode2", label: "OpenCode 2", group: groupPrimary, executable: "opencode2",
			launchArgs: []string{"--standalone"}, resumeArgs: []string{"--session", "$TOKEN"},
		},
		{
			id: "antigravity", label: "Antigravity", group: groupPrimary, executable: "agy",
			searchTerms: []string{"agy"}, resumeArgs: []string{"--conversation", "$TOKEN"},
		},
		{
			id: "codex", label: "Codex", group: groupPrimary, executable: "codex",
			resumeArgs: []string{"resume", "$TOKEN"}, fallbackArgs: []string{"resume", "--last"},
		},
		{
			id: "shell", label: "Shell", group: groupTerminal,
		},
	}

	for _, tc := range tests {
		t.Run(tc.id, func(t *testing.T) {
			def, ok := Lookup(tc.id)
			if !ok {
				t.Fatalf("Lookup(%q) not found", tc.id)
			}
			if def.Label != tc.label || def.Group != tc.group || def.Executable != tc.executable {
				t.Errorf("definition = label %q group %q executable %q", def.Label, def.Group, def.Executable)
			}
			if !reflect.DeepEqual(def.Aliases, tc.aliases) {
				t.Errorf("Aliases = %v, want %v", def.Aliases, tc.aliases)
			}
			if !reflect.DeepEqual(def.Requires, tc.requires) {
				t.Errorf("Requires = %v, want %v", def.Requires, tc.requires)
			}
			if !reflect.DeepEqual(def.LaunchArgs, tc.launchArgs) {
				t.Errorf("LaunchArgs = %v, want %v", def.LaunchArgs, tc.launchArgs)
			}
			if !reflect.DeepEqual(def.SearchAliases, tc.searchTerms) {
				t.Errorf("SearchAliases = %v, want %v", def.SearchAliases, tc.searchTerms)
			}
			if !reflect.DeepEqual(def.ResumeArgs, tc.resumeArgs) {
				t.Errorf("ResumeArgs = %v, want %v", def.ResumeArgs, tc.resumeArgs)
			}
			if !reflect.DeepEqual(def.FallbackArgs, tc.fallbackArgs) {
				t.Errorf("FallbackArgs = %v, want %v", def.FallbackArgs, tc.fallbackArgs)
			}
			if def.UserShell != (tc.id == "shell") {
				t.Errorf("UserShell = %v for %q", def.UserShell, tc.id)
			}
		})
	}
}

func TestCatalogResumeAndHookCounts(t *testing.T) {
	defs := Definitions()
	resumeCount := 0
	hookIDs := make(map[string]bool)
	for _, def := range defs {
		hasRecipe := len(def.ResumeArgs) > 0 || len(def.FallbackArgs) > 0
		if hasRecipe {
			resumeCount++
		}
		wantMode := resumeNone
		if hasRecipe {
			wantMode = resumeToken
		}
		if def.Capabilities.ResumeMode != wantMode {
			t.Errorf("%s ResumeMode = %q, want %q", def.ID, def.Capabilities.ResumeMode, wantMode)
		}
		if def.Capabilities.Hook {
			hookIDs[def.ID] = true
		}
	}
	if resumeCount != 26 {
		t.Errorf("resume recipe count = %d, want 26", resumeCount)
	}
	if len(managedHookProviders) != 21 {
		t.Errorf("managed hook provider count = %d, want 21", len(managedHookProviders))
	}
	if len(hookIDs) != 22 {
		t.Errorf("Hook=true count = %d, want 22", len(hookIDs))
	}
	if !hookIDs["claude"] {
		t.Errorf("claude must have Hook=true")
	}
	for id := range managedHookProviders {
		if !hookIDs[id] {
			t.Errorf("managed hook provider %q must have Hook=true", id)
		}
	}
	for _, id := range []string{"codex", "opencode", "aider", "shell"} {
		if hookIDs[id] {
			t.Errorf("%q must not have Hook=true", id)
		}
	}
}

func TestCatalogCapabilityOverrides(t *testing.T) {
	claude, _ := Lookup("claude")
	if !claude.Capabilities.Hook || !claude.Capabilities.Program || !claude.Capabilities.Title ||
		claude.Capabilities.Plugin || !claude.Capabilities.TerminalTaskCompletion {
		t.Errorf("claude capabilities = %+v", claude.Capabilities)
	}
	if claude.Capabilities.ResumeMode != resumeToken {
		t.Errorf("claude resume mode = %q", claude.Capabilities.ResumeMode)
	}

	codex, _ := Lookup("codex")
	if codex.Capabilities.Hook || !codex.Capabilities.Program || !codex.Capabilities.Title ||
		codex.Capabilities.Plugin || !codex.Capabilities.TerminalTaskCompletion {
		t.Errorf("codex capabilities = %+v", codex.Capabilities)
	}

	opencode, _ := Lookup("opencode")
	if opencode.Capabilities.Hook || opencode.Capabilities.Program || opencode.Capabilities.Title ||
		!opencode.Capabilities.Plugin || opencode.Capabilities.TerminalTaskCompletion {
		t.Errorf("opencode capabilities = %+v", opencode.Capabilities)
	}

	aider, _ := Lookup("aider")
	if aider.Capabilities.Hook || aider.Capabilities.Program || aider.Capabilities.Title ||
		aider.Capabilities.Plugin || aider.Capabilities.TerminalTaskCompletion ||
		aider.Capabilities.ResumeMode != resumeNone {
		t.Errorf("aider capabilities = %+v", aider.Capabilities)
	}

	shell, _ := Lookup("shell")
	if shell.Capabilities.ResumeMode != resumeNone {
		t.Errorf("shell resume mode = %q", shell.Capabilities.ResumeMode)
	}
}

func TestCatalogReturnsCopies(t *testing.T) {
	first := Definitions()
	dshIndex := -1
	for i := range first {
		if first[i].ID == "dsh" {
			dshIndex = i
			break
		}
	}
	if dshIndex < 0 {
		t.Fatal("dsh not found")
	}
	first[dshIndex].Aliases[0] = "mutated"
	first[dshIndex].LaunchArgs = append(first[dshIndex].LaunchArgs, "mutated")

	second := Definitions()
	if got := second[dshIndex].Aliases[0]; got != "dst" {
		t.Errorf("catalog alias mutated through Definitions: %q", got)
	}
	if len(second[dshIndex].LaunchArgs) != 1 {
		t.Errorf("catalog launch args mutated through Definitions: %v", second[dshIndex].LaunchArgs)
	}

	looked, _ := Lookup("dsh")
	looked.Aliases[0] = "mutated-again"
	again, _ := Lookup("dsh")
	if again.Aliases[0] != "dst" {
		t.Errorf("catalog alias mutated through Lookup: %q", again.Aliases[0])
	}

	if _, ok := Lookup("not-a-harness"); ok {
		t.Error("Lookup of an unknown ID returned true")
	}
}
