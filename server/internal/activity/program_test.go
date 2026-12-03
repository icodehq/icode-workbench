package activity

import "testing"

func TestParseProgramStatusBody(t *testing.T) {
	query, _, ok := ParseProgramStatusBody(" ? ")
	if !ok || !query {
		t.Fatal("query not recognized")
	}
	_, report, ok := ParseProgramStatusBody("state=working:kind=permission:app=claude-code:progress=42")
	if !ok || report.State != ProgramWorking || report.Kind == nil || *report.Kind != ProgramPermission || report.App == nil || *report.App != "claude-code" {
		t.Fatalf("report = %+v ok=%v", report, ok)
	}
	_, report, ok = ParseProgramStatusBody("state=done:msg=eA==:title=dGl0bGU=")
	if !ok || report.State != ProgramDone || report.Compacting {
		t.Fatalf("done = %+v", report)
	}
	_, report, ok = ParseProgramStatusBody("state=working:app=pi:msg=Q29tcGFjdGluZyBjb250ZXh0")
	if !ok || report.State != ProgramWorking || !report.Compacting || report.App == nil || *report.App != "pi" {
		t.Fatalf("compacting = %+v", report)
	}
	_, report, ok = ParseProgramStatusBody("state=working:app=pi:msg=Q29tcGFjdGluZyBjb250ZXh0cw==")
	if !ok || report.Compacting {
		t.Fatalf("non-compacting message accepted = %+v", report)
	}
	if _, _, ok := ParseProgramStatusBody("id=agent-1:state=working:app=claude-code"); ok {
		t.Fatal("child record accepted")
	}
	if _, _, ok := ParseProgramStatusBody("id=:state=done"); !ok {
		t.Fatal("empty id root record rejected")
	}
	for _, body := range []string{"", "state=thinking", "kind=permission"} {
		if _, _, ok := ParseProgramStatusBody(body); ok {
			t.Errorf("%q accepted", body)
		}
	}
}

func TestClassifyTerminalTitle(t *testing.T) {
	tests := []struct {
		title string
		state TerminalState
		ok    bool
	}{
		{"⠋ Fix the bug", TerminalWorking, true},
		{"⠋ Action Required", TerminalWaiting, true},
		{"Permission required", TerminalWaiting, true},
		{"Do you want to continue? (y/N)", TerminalWaiting, true},
		{"✳ Claude Code", TerminalIdle, true},
		{"vim src/index.go", "", false},
		{"", "", false},
	}
	for _, tc := range tests {
		state, ok := ClassifyTerminalTitle(tc.title)
		if state != tc.state || ok != tc.ok {
			t.Errorf("%q -> %q/%v, want %q/%v", tc.title, state, ok, tc.state, tc.ok)
		}
	}
}
