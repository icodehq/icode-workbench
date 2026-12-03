package activity

import "testing"

func TestVersionGates(t *testing.T) {
	if !versionAtLeast("2.1.335 (Claude Code)", 2, 1, 63) {
		t.Error("Claude version rejected")
	}
	if versionAtLeast("2.1.62", 2, 1, 63) {
		t.Error("old Claude accepted")
	}
	if !versionAtLeast("0.164.0", 0, 164, 0) {
		t.Error("Codex version rejected")
	}
	if versionAtLeast("0.163.9", 0, 164, 0) {
		t.Error("old Codex accepted")
	}
	if !versionAtLeast("1.7.0", 1, 1, 0) {
		t.Error("Pi version rejected")
	}
	if versionAtLeast("1.0.9", 1, 1, 0) {
		t.Error("old Pi accepted")
	}
}
