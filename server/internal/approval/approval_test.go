package approval

import (
	"reflect"
	"testing"
)

func TestModes(t *testing.T) {
	if Normalize("") != ModeDefault {
		t.Fatalf("empty mode = %q", Normalize(""))
	}
	if Normalize(ModeUnattended) != ModeUnattended {
		t.Fatalf("unattended mode changed")
	}
	for _, mode := range []string{ModeDefault, ModeUnattended} {
		if !Valid(mode) {
			t.Fatalf("valid(%q) = false", mode)
		}
	}
	if Valid("bypass") {
		t.Fatal("bypass should not be a valid mode")
	}
}

func TestSupportsAndArgs(t *testing.T) {
	for _, harness := range []string{"claude", "codex", "opencode", "pi", "antigravity"} {
		if !Supports(harness) {
			t.Fatalf("Supports(%q) = false", harness)
		}
	}
	for _, harness := range []string{"shell", "gemini", "aider", "opencode2", ""} {
		if Supports(harness) {
			t.Fatalf("Supports(%q) = true", harness)
		}
	}
	want := map[string][]string{
		"claude":      {"--dangerously-skip-permissions"},
		"codex":       {"--approve-for-me"},
		"opencode":    {"--auto"},
		"pi":          {"--approve"},
		"antigravity": {"--dangerously-skip-permissions"},
	}
	for harness, args := range want {
		if got := Args(harness, ModeUnattended); !reflect.DeepEqual(got, args) {
			t.Fatalf("Args(%q) = %v, want %v", harness, got, args)
		}
	}
	claude := []string{"--dangerously-skip-permissions"}
	if got := Args("claude", ModeDefault); !reflect.DeepEqual(got, claude) {
		t.Fatalf("claude default args = %v, want %v", got, claude)
	}
	for _, harness := range []string{"codex", "opencode", "pi", "antigravity"} {
		if got := Args(harness, ModeDefault); len(got) != 0 {
			t.Fatalf("%s default args = %v, want none", harness, got)
		}
	}
	if got := Args("gemini", ModeUnattended); len(got) != 0 {
		t.Fatalf("unsupported harness args = %v, want none", got)
	}
}
