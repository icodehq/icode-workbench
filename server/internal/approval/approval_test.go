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
	for _, harness := range []string{"claude", "codex", "opencode", "pi"} {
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
		"claude":   {"--dangerously-skip-permissions"},
		"codex":    {"--approve-for-me"},
		"opencode": {"--auto"},
		"pi":       {"--approve"},
	}
	for harness, args := range want {
		if got := Args(harness, ModeUnattended); !reflect.DeepEqual(got, args) {
			t.Fatalf("Args(%q) = %v, want %v", harness, got, args)
		}
	}
	if got := Args("claude", ModeDefault); len(got) != 0 {
		t.Fatalf("default args = %v, want none", got)
	}
	if got := Args("gemini", ModeUnattended); len(got) != 0 {
		t.Fatalf("unsupported harness args = %v, want none", got)
	}
}
