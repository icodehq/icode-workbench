package harness

import (
	"reflect"
	"testing"
)

var expectedCatalogIDs = []string{"claude", "codex", "opencode", "pi", "antigravity"}

func TestCatalogOrderAndShape(t *testing.T) {
	defs := Definitions()
	if len(defs) != 5 {
		t.Fatalf("Definitions() length = %d, want 5", len(defs))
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
	}
	if groups[groupPrimary] != 5 || groups["secondary"] != 0 || groups["terminal"] != 0 {
		t.Errorf("group counts = %v, want primary 5 secondary 0 terminal 0", groups)
	}
	if defs[0].ID != "claude" || defs[len(defs)-1].ID != "antigravity" {
		t.Errorf("catalog endpoints = %q..%q, want claude..antigravity", defs[0].ID, defs[len(defs)-1].ID)
	}
}

func TestCatalogSpecialEntries(t *testing.T) {
	tests := []struct {
		id           string
		label        string
		group        string
		executable   string
		resumeArgs   []string
		fallbackArgs []string
	}{
		{
			id: "claude", label: "Claude Code", group: groupPrimary, executable: "claude",
			resumeArgs: []string{"--resume", "$TOKEN"}, fallbackArgs: []string{"--continue"},
		},
		{
			id: "codex", label: "Codex", group: groupPrimary, executable: "codex",
			resumeArgs: []string{"resume", "$TOKEN"}, fallbackArgs: []string{"resume", "--last"},
		},
		{
			id: "opencode", label: "OpenCode", group: groupPrimary, executable: "opencode",
			resumeArgs: []string{"--session", "$TOKEN"}, fallbackArgs: []string{"--continue"},
		},
		{
			id: "pi", label: "Pi", group: groupPrimary, executable: "pi",
			resumeArgs: []string{"--session", "$TOKEN"},
		},
		{
			id: "antigravity", label: "Antigravity", group: groupPrimary, executable: "agy",
			resumeArgs: []string{"--conversation", "$TOKEN"}, fallbackArgs: []string{"--continue"},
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
			if !reflect.DeepEqual(def.ResumeArgs, tc.resumeArgs) {
				t.Errorf("ResumeArgs = %v, want %v", def.ResumeArgs, tc.resumeArgs)
			}
			if !reflect.DeepEqual(def.FallbackArgs, tc.fallbackArgs) {
				t.Errorf("FallbackArgs = %v, want %v", def.FallbackArgs, tc.fallbackArgs)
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
	if resumeCount != 5 {
		t.Errorf("resume recipe count = %d, want 5", resumeCount)
	}
	if len(hookIDs) != 1 || !hookIDs["claude"] {
		t.Errorf("Hook=true IDs = %v, want only claude", hookIDs)
	}
	for _, id := range []string{"codex", "opencode", "pi", "antigravity"} {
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

	pi, _ := Lookup("pi")
	if pi.Capabilities.Hook || !pi.Capabilities.Program || pi.Capabilities.Title ||
		pi.Capabilities.Plugin || pi.Capabilities.TerminalTaskCompletion ||
		pi.Capabilities.ResumeMode != resumeToken {
		t.Errorf("pi capabilities = %+v", pi.Capabilities)
	}

	antigravity, _ := Lookup("antigravity")
	if antigravity.Capabilities.Hook || antigravity.Capabilities.Program || antigravity.Capabilities.Title ||
		antigravity.Capabilities.Plugin || antigravity.Capabilities.TerminalTaskCompletion ||
		antigravity.Capabilities.ResumeMode != resumeToken {
		t.Errorf("antigravity capabilities = %+v", antigravity.Capabilities)
	}
}

func TestCatalogReturnsCopies(t *testing.T) {
	first := Definitions()
	first[0].ResumeArgs[0] = "mutated"
	first[0].FallbackArgs[0] = "mutated"

	second := Definitions()
	if got := second[0].ResumeArgs[0]; got != "--resume" {
		t.Errorf("catalog resume args mutated through Definitions: %q", got)
	}
	if got := second[0].FallbackArgs[0]; got != "--continue" {
		t.Errorf("catalog fallback args mutated through Definitions: %q", got)
	}

	looked, _ := Lookup("claude")
	looked.ResumeArgs[0] = "mutated-again"
	again, _ := Lookup("claude")
	if again.ResumeArgs[0] != "--resume" {
		t.Errorf("catalog resume args mutated through Lookup: %q", again.ResumeArgs[0])
	}

	if _, ok := Lookup("not-a-harness"); ok {
		t.Error("Lookup of an unknown ID returned true")
	}
}
