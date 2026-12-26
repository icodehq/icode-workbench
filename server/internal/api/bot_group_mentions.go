package api

import (
	"sort"
	"strings"
	"unicode"
)

type groupMentionResult struct {
	Members  []BotGroupMember
	Everyone bool
}

func isMentionWordRune(r rune) bool {
	return r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r)
}

// maskGroupCode replaces Markdown fenced code blocks and inline code spans
// with spaces so mentions inside them never wake anyone. Offsets and line
// structure are preserved.
func maskGroupCode(text string) []rune {
	lines := strings.SplitAfter(text, "\n")
	out := make([]rune, 0, len(text))
	inFence := false
	var fenceChar rune
	fenceLen := 0
	for _, line := range lines {
		trimmed := strings.TrimLeft(line, " \t")
		if !inFence {
			if char, count, ok := parseGroupFenceOpen(trimmed); ok {
				inFence = true
				fenceChar = char
				fenceLen = count
				out = appendSpacesRunes(out, line)
				continue
			}
			out = append(out, maskGroupInlineCode(line)...)
			continue
		}
		closed := false
		trimmedNoNL := strings.TrimRight(trimmed, "\r\n")
		if char, count, ok := parseGroupFenceRun(trimmedNoNL); ok && char == fenceChar && count >= fenceLen {
			rest := trimmedNoNL[count:]
			if strings.TrimSpace(rest) == "" {
				closed = true
			}
		}
		out = appendSpacesRunes(out, line)
		if closed {
			inFence = false
		}
	}
	return out
}

func parseGroupFenceOpen(trimmed string) (rune, int, bool) {
	run, count, ok := parseGroupFenceRun(trimmed)
	if !ok || count < 3 {
		return 0, 0, false
	}
	return run, count, true
}

func parseGroupFenceRun(line string) (rune, int, bool) {
	if line == "" {
		return 0, 0, false
	}
	var runeValue rune
	switch line[0] {
	case '`':
		runeValue = '`'
	case '~':
		runeValue = '~'
	default:
		return 0, 0, false
	}
	count := 0
	for _, r := range line {
		if r != runeValue {
			break
		}
		count++
	}
	return runeValue, count, true
}

func appendSpacesRunes(out []rune, value string) []rune {
	for range value {
		out = append(out, ' ')
	}
	return out
}

func maskGroupInlineCode(line string) []rune {
	runes := []rune(line)
	for index := 0; index < len(runes); {
		if runes[index] != '`' {
			index++
			continue
		}
		openCount := 0
		for index+openCount < len(runes) && runes[index+openCount] == '`' {
			openCount++
		}
		// Find a matching run of exactly openCount backticks later on the line.
		search := index + openCount
		closeStart := -1
		closeLen := 0
		for search < len(runes) {
			if runes[search] != '`' {
				search++
				continue
			}
			runLen := 0
			for search+runLen < len(runes) && runes[search+runLen] == '`' {
				runLen++
			}
			if runLen == openCount {
				closeStart = search
				closeLen = runLen
				break
			}
			search += runLen
		}
		if closeStart < 0 {
			index += openCount
			continue
		}
		for pos := index; pos < closeStart+closeLen; pos++ {
			runes[pos] = ' '
		}
		index = closeStart + closeLen
	}
	return runes
}

// parseGroupMentions finds member mentions outside code spans and fenced code
// blocks. Names match case-insensitively with longest-match precedence, and
// the canonical member name is returned. Mentions must not be glued to a
// preceding word character or email-local punctuation.
func parseGroupMentions(text string, members []BotGroupMember, allowEveryone bool) groupMentionResult {
	masked := maskGroupCode(text)
	sorted := make([]BotGroupMember, len(members))
	copy(sorted, members)
	sort.SliceStable(sorted, func(i, j int) bool {
		left := len([]rune(sorted[i].Name))
		right := len([]rune(sorted[j].Name))
		if left != right {
			return left > right
		}
		return sorted[i].ID < sorted[j].ID
	})
	seen := make(map[string]bool)
	var result groupMentionResult
	for index := 0; index < len(masked); {
		if masked[index] != '@' {
			index++
			continue
		}
		if index > 0 {
			prev := masked[index-1]
			if isMentionWordRune(prev) || prev == '.' || prev == '@' {
				index++
				continue
			}
		}
		if allowEveryone && matchesGroupKeyword(masked, index, "@everyone", true) {
			result.Everyone = true
			index += len([]rune("@everyone"))
			continue
		}
		matched := false
		for _, member := range sorted {
			name := []rune(strings.TrimSpace(member.Name))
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
			if !seen[member.ID] {
				seen[member.ID] = true
				result.Members = append(result.Members, member)
			}
			index = after
			matched = true
			break
		}
		if !matched {
			index++
		}
	}
	return result
}

func matchesGroupKeyword(text []rune, at int, keyword string, fold bool) bool {
	word := []rune(keyword)
	if at+len(word) > len(text) {
		return false
	}
	if fold {
		if !runesEqualFold(text[at:at+len(word)], word) {
			return false
		}
	} else if string(text[at:at+len(word)]) != keyword {
		return false
	}
	after := at + len(word)
	return after >= len(text) || !isMentionWordRune(text[after])
}

func runesEqualFold(left, right []rune) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if unicode.ToLower(left[index]) != unicode.ToLower(right[index]) {
			return false
		}
	}
	return true
}

// parseGroupReplyMentions returns the members a member reply hands off to.
// @everyone never wakes members from a reply.
func parseGroupReplyMentions(text string, members []BotGroupMember) []BotGroupMember {
	return parseGroupMentions(text, members, false).Members
}
