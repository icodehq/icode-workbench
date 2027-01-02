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

func TestBotLayoutGuideRules(t *testing.T) {
	for _, want := range []string{
		"layout show", "layout move", "layout folder create", "layout folder rename",
		"layout folder icon", "layout folder move", "layout folder delete",
		"--folder", "--after", "--before", "--first", "--last",
		"iCode Product", "Rex", "Rhea", "Mia", "iCode Team",
		"local storage", "restart",
	} {
		if !strings.Contains(BotManagementGuide, want) {
			t.Fatalf("BotManagementGuide does not mention %q", want)
		}
	}
	for _, want := range []string{
		"supervisor Bot", "user directly", "local storage", "modify",
		"close or restart the iCode desktop app", "desktop processes",
		"internal storage or implementation details",
	} {
		if !strings.Contains(BotWorkGuide, want) {
			t.Fatalf("BotWorkGuide does not mention %q", want)
		}
	}
	for _, forbidden := range []string{"layout show", "layout move", "layout folder", "icodectl layout"} {
		if strings.Contains(BotWorkGuide, forbidden) {
			t.Fatalf("BotWorkGuide leaked supervisor layout commands %q", forbidden)
		}
	}
	if !strings.Contains(BotWorkGuide, "Can manage bots") {
		t.Fatal("BotWorkGuide should explain the supervisor capability boundary")
	}
}
