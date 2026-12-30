package api

import (
	"sort"
	"strings"
	"unicode"
)

// groupCompactDetection is a parsed compact command post. Only mentions that
// open the post before the command address it; words after /compact steer the
// summary and never wake anyone.
type groupCompactDetection struct {
	Command  BotGroupCommand
	Members  []BotGroupMember
	Everyone bool
}

func groupCompactSeparator(r rune) bool {
	if unicode.IsSpace(r) {
		return true
	}
	switch r {
	case ',', ':', '!', '?', '\uFF0C', '\u3001', '\uFF1A', '\uFF01', '\uFF1F':
		return true
	default:
		return false
	}
}

func skipGroupCompactSeparators(runes []rune, index int) int {
	for index < len(runes) && groupCompactSeparator(runes[index]) {
		index++
	}
	return index
}

func sortedGroupMembersByName(members []BotGroupMember) []BotGroupMember {
	sorted := make([]BotGroupMember, len(members))
	copy(sorted, members)
	sort.SliceStable(sorted, func(i, j int) bool {
		left := len([]rune(strings.TrimSpace(sorted[i].Name)))
		right := len([]rune(strings.TrimSpace(sorted[j].Name)))
		if left != right {
			return left > right
		}
		return sorted[i].ID < sorted[j].ID
	})
	return sorted
}

// matchGroupLeadingMention matches one @Name or @everyone at index in masked.
func matchGroupLeadingMention(
	masked []rune,
	index int,
	members []BotGroupMember,
	allowEveryone bool,
) (member *BotGroupMember, everyone bool, end int) {
	if index >= len(masked) || masked[index] != '@' {
		return nil, false, index
	}
	if allowEveryone && matchesGroupKeyword(masked, index, "@everyone", true) {
		return nil, true, index + len([]rune("@everyone"))
	}
	for i := range members {
		name := []rune(strings.TrimSpace(members[i].Name))
		if len(name) == 0 || index+1+len(name) > len(masked) {
			continue
		}
		if !runesEqualFold(masked[index+1:index+1+len(name)], name) {
			continue
		}
		after := index + 1 + len(name)
		if after < len(masked) && isMentionWordRune(masked[after]) {
			continue
		}
		selected := members[i]
		return &selected, false, after
	}
	return nil, false, index
}

// hasIndentedGroupCode reports an indented code line after a newline in prefix
// (before the command). Orca rejects compact when indented code sits between
// the address list and the command.
func hasIndentedGroupCode(prefix []rune) bool {
	lines := strings.Split(string(prefix), "\n")
	for index := 1; index < len(lines); index++ {
		line := lines[index]
		trimmed := strings.TrimLeft(line, " \t")
		if trimmed == "" {
			continue
		}
		prefixed := strings.HasPrefix(line, "    ") || strings.HasPrefix(line, "\t") ||
			func() bool {
				// Up to three spaces then a tab is also indented code.
				count := 0
				for count < len(line) && count < 4 && line[count] == ' ' {
					count++
				}
				return count < len(line) && line[count] == '\t'
			}()
		if prefixed {
			return true
		}
	}
	return false
}

// parseGroupCompactCommand detects a `/compact [instructions]` owner post.
// It returns nil for ordinary posts or commands inside code/quotes.
func parseGroupCompactCommand(
	text string,
	members []BotGroupMember,
	allowEveryone bool,
	hasAttachments bool,
) *groupCompactDetection {
	if hasAttachments {
		return nil
	}
	original := []rune(text)
	masked := maskGroupCode(text)
	sorted := sortedGroupMembersByName(members)
	index := skipGroupCompactSeparators(original, 0)
	start := index
	var selected []BotGroupMember
	seen := make(map[string]bool)
	everyone := false
	addressed := false
	for index < len(original) && original[index] == '@' && masked[index] == '@' {
		member, isEveryone, end := matchGroupLeadingMention(masked, index, sorted, allowEveryone)
		if member == nil && !isEveryone {
			break
		}
		if member != nil {
			if !seen[member.ID] {
				seen[member.ID] = true
				selected = append(selected, *member)
			}
			index = skipGroupCompactSeparators(original, end)
			start = index
			addressed = true
			continue
		}
		if isEveryone {
			everyone = true
			index = skipGroupCompactSeparators(original, end)
			start = index
			addressed = true
		}
	}
	if !addressed {
		// Without a name, leading punctuation is the sentence's own, not a
		// separator. Only whitespace may precede a bare /compact.
		if strings.TrimSpace(string(original[:index])) != "" {
			return nil
		}
	}
	if start > len(original) {
		return nil
	}
	prefixEnd := start + 1
	if prefixEnd > len(original) {
		prefixEnd = len(original)
	}
	if hasIndentedGroupCode(original[:prefixEnd]) {
		return nil
	}
	rest := strings.TrimRightFunc(string(original[start:]), unicode.IsSpace)
	if len(rest) < len("/compact") || !strings.EqualFold(rest[:len("/compact")], "/compact") {
		return nil
	}
	after := rest[len("/compact"):]
	if after != "" {
		first, _ := utf8FirstRune(after)
		if !unicode.IsSpace(first) {
			return nil
		}
	}
	instructions := strings.TrimSpace(after)
	return &groupCompactDetection{
		Command:  BotGroupCommand{Name: "compact", Instructions: instructions},
		Members:  selected,
		Everyone: everyone,
	}
}

func utf8FirstRune(value string) (rune, int) {
	for _, r := range value {
		return r, len(string(r))
	}
	return 0, 0
}

// resolveGroupPostAudience resolves the members an owner post reaches.
// Command posts use only the leading address list before the command, then
// fall back to replyMode; ordinary posts keep the existing anywhere-mention
// behaviour.
func resolveGroupPostAudience(
	text string,
	members []BotGroupMember,
	replyMode BotGroupReplyMode,
) (targets []BotGroupMember, trigger string, everyone bool) {
	mentions := parseGroupMentions(text, members, true)
	switch {
	case mentions.Everyone:
		return append([]BotGroupMember(nil), members...), groupTriggerEveryone, true
	case len(mentions.Members) > 0:
		return append([]BotGroupMember(nil), mentions.Members...), groupTriggerMention, false
	case replyMode.Kind == groupReplyModeBot:
		for _, member := range members {
			if member.BotID == replyMode.BotID {
				return []BotGroupMember{member}, groupTriggerDefaultReplier, false
			}
		}
	case replyMode.Kind == groupReplyModeAll:
		return append([]BotGroupMember(nil), members...), groupTriggerAll, false
	}
	return nil, "", false
}

func resolveGroupCompactAudience(
	detection *groupCompactDetection,
	members []BotGroupMember,
	replyMode BotGroupReplyMode,
) []BotGroupMember {
	if detection.Everyone {
		return append([]BotGroupMember(nil), members...)
	}
	if len(detection.Members) > 0 {
		active := make(map[string]bool, len(members))
		for _, member := range members {
			active[member.ID] = true
		}
		out := make([]BotGroupMember, 0, len(detection.Members))
		for _, member := range detection.Members {
			if active[member.ID] {
				out = append(out, member)
			}
		}
		return out
	}
	switch replyMode.Kind {
	case groupReplyModeBot:
		for _, member := range members {
			if member.BotID == replyMode.BotID {
				return []BotGroupMember{member}
			}
		}
	case groupReplyModeAll:
		return append([]BotGroupMember(nil), members...)
	}
	return nil
}
