package session

import (
	"strings"
	"testing"
)

func TestBotManagementGuideStage2ACommands(t *testing.T) {
	for _, want := range []string{
		"bot update", "--instructions-file", "--model",
		"group update", "--reply-mode",
		"--attach",
		"group turn retry|steer|send-now",
		"group respond", "--request", "--answer",
		"bot chats", "bot read", "--chat", "--limit",
		"one-way-door", "stage 2A", "stage 2B", "`--text`", "own model",
	} {
		if !strings.Contains(BotManagementGuide, want) {
			t.Fatalf("BotManagementGuide does not mention %q", want)
		}
	}
	if strings.Contains(BotWorkGuide, "group update") || strings.Contains(BotWorkGuide, "bot update") {
		t.Fatal("BotWorkGuide leaked supervisor-only stage 2A commands")
	}
}
