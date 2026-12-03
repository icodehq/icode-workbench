package activity

import (
	"strings"
	"testing"
)

func TestParserSplitQuery(t *testing.T) {
	var parser terminalParser
	events, replies := parser.feed([]byte("\x1b]7501;"))
	if len(events) != 0 || len(replies) != 0 {
		t.Fatalf("partial query produced events=%v replies=%v", events, replies)
	}
	events, replies = parser.feed([]byte("?\x1b\\"))
	if len(events) != 0 || len(replies) != 1 || string(replies[0]) != ProgramStatusQueryReply {
		t.Fatalf("query events=%v replies=%q", events, replies)
	}
}

func TestParserProgramReportSplit(t *testing.T) {
	var parser terminalParser
	if events, _ := parser.feed([]byte("\x1b]7501;state=work")); len(events) != 0 {
		t.Fatalf("partial report = %+v", events)
	}
	events, replies := parser.feed([]byte("ing:app=codex\x1b\\"))
	if len(replies) != 0 || len(events) != 1 {
		t.Fatalf("events=%+v replies=%q", events, replies)
	}
	event := events[0]
	if event.source != SourceProgram || event.state != TerminalWorking || event.app == nil || *event.app != "codex" {
		t.Fatalf("event = %+v", event)
	}
}

func TestParserBlockedAndTitle(t *testing.T) {
	var parser terminalParser
	events, _ := parser.feed([]byte("\x1b]7501;state=blocked:kind=question\x07\x1b]0;⠋ Build\x07"))
	if len(events) != 2 {
		t.Fatalf("events = %+v", events)
	}
	if events[0].source != SourceProgram || events[0].state != TerminalWaiting || events[0].kind == nil || *events[0].kind != ProgramQuestion {
		t.Fatalf("blocked = %+v", events[0])
	}
	if events[1].source != SourceTitle || events[1].title == nil || *events[1].title != "⠋ Build" {
		t.Fatalf("title = %+v", events[1])
	}
}

func TestParserIgnoresChildAndEcho(t *testing.T) {
	var parser terminalParser
	events, replies := parser.feed([]byte("\x1b]7501;id=agent:state=working\x1b\\"))
	if len(events) != 0 || len(replies) != 0 {
		t.Fatalf("child events=%+v replies=%q", events, replies)
	}
	events, replies = parser.feed([]byte("\x1b]7501;?:states=idle,working\x1b\\"))
	if len(events) != 0 || len(replies) != 0 {
		t.Fatalf("echo events=%+v replies=%q", events, replies)
	}
}

func TestParserOversizedBody(t *testing.T) {
	var parser terminalParser
	body := "state=working:" + strings.Repeat("x", programBodyMax+10)
	events, replies := parser.feed([]byte("\x1b]7501;" + body + "\x1b\\"))
	if len(events) != 0 || len(replies) != 0 {
		t.Fatalf("oversized events=%+v replies=%q", events, replies)
	}
}
