package api

import (
	"strings"
	"testing"
)

func mentionMembers(names ...string) []BotGroupMember {
	out := make([]BotGroupMember, 0, len(names))
	for index, name := range names {
		out = append(out, BotGroupMember{ID: "gmem_" + string(rune('a'+index)), Name: name})
	}
	return out
}

func mentionNames(result groupMentionResult) []string {
	names := make([]string, 0, len(result.Members))
	for _, member := range result.Members {
		names = append(names, member.Name)
	}
	return names
}

func TestParseGroupMentions(t *testing.T) {
	members := mentionMembers("Nova", "Nova Bot", "Patch", "Scribe")
	cases := []struct {
		name     string
		text     string
		want     []string
		everyone bool
	}{
		{"basic", "@Nova check @Patch", []string{"Nova", "Patch"}, false},
		{"longest multiword", "@Nova Bot please", []string{"Nova Bot"}, false},
		{"multiword then short", "@Nova Bot and @Nova", []string{"Nova Bot", "Nova"}, false},
		{"case insensitive canonical", "@nova @PATCH", []string{"Nova", "Patch"}, false},
		{"everyone", "@everyone ship it", nil, true},
		{"dedupe", "@Nova and @Nova again", []string{"Nova"}, false},
		{"inline code ignored", "use `@Nova` not @Patch", []string{"Patch"}, false},
		{"fenced code ignored", "```\n@Nova\n```\n@Scribe", []string{"Scribe"}, false},
		{"tilde fence ignored", "~~~\n@Nova\n~~~", nil, false},
		{"unclosed inline is text", "`@Nova", []string{"Nova"}, false},
		{"email not mention", "mail me at foo@Nova", nil, false},
		{"word glued", "@Novax", nil, false},
		{"punctuation boundary", "@Nova, @Patch!", []string{"Nova", "Patch"}, false},
		{"at start and parens", "(@Nova)", []string{"Nova"}, false},
		{"everyone deduped", "@Nova @everyone", []string{"Nova"}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			result := parseGroupMentions(tc.text, members, true)
			if strings.Join(mentionNames(result), ",") != strings.Join(tc.want, ",") {
				t.Fatalf("mentions = %v, want %v", mentionNames(result), tc.want)
			}
			if result.Everyone != tc.everyone {
				t.Fatalf("everyone = %v, want %v", result.Everyone, tc.everyone)
			}
		})
	}
	// @everyone never wakes from a reply.
	reply := parseGroupMentions("@everyone", members, false)
	if reply.Everyone || len(reply.Members) != 0 {
		t.Fatalf("reply everyone = %+v", reply)
	}
	// Masking preserves length.
	text := "a `@Nova` b\n```\n@Patch\n```\n@Scribe"
	if len([]rune(maskGroupCode(text))) != len([]rune(text)) {
		t.Fatalf("mask changed length: %q", string(maskGroupCode(text)))
	}
}
