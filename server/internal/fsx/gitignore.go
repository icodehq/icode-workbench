package fsx

import (
	"path"
	"strings"
)

// gitPattern is one compiled .gitignore-style pattern.
type gitPattern struct {
	negated         bool
	dirOnly         bool
	anchored        bool
	hasSlash        bool
	caseInsensitive bool
	segments        []string
	raw             string
}

// parseGitignore parses one ignore file body.
func parseGitignore(data []byte) []*gitPattern {
	return parseGitignoreCase(data, false)
}

func parseGitignoreCase(data []byte, caseInsensitive bool) []*gitPattern {
	lines := splitLines(data)
	patterns := make([]*gitPattern, 0, len(lines))
	for _, line := range lines {
		if pattern := parseGitignoreLine(line, caseInsensitive); pattern != nil {
			patterns = append(patterns, pattern)
		}
	}
	return patterns
}

func splitLines(data []byte) []string {
	var lines []string
	start := 0
	for i := 0; i < len(data); i++ {
		if data[i] == '\n' {
			line := string(data[start:i])
			line = trimTrailingCR(line)
			lines = append(lines, line)
			start = i + 1
		}
	}
	if start < len(data) {
		lines = append(lines, trimTrailingCR(string(data[start:])))
	}
	return lines
}

func trimTrailingCR(line string) string {
	if len(line) > 0 && line[len(line)-1] == '\r' {
		return line[:len(line)-1]
	}
	return line
}

func parseGitignoreLine(line string, caseInsensitive bool) *gitPattern {
	line = trimUnescapedTrailingSpaces(line)
	if line == "" {
		return nil
	}
	if line[0] == '#' {
		return nil
	}
	negated := false
	if line[0] == '\\' && len(line) > 1 && (line[1] == '#' || line[1] == '!') {
		line = line[1:]
	} else if line[0] == '!' {
		negated = true
		line = line[1:]
		if line == "" {
			return nil
		}
	}

	dirOnly := false
	if len(line) > 1 && line[len(line)-1] == '/' && !isEscaped(line, len(line)-1) {
		dirOnly = true
		line = line[:len(line)-1]
	}
	anchored := false
	if line[0] == '/' {
		anchored = true
		line = line[1:]
	}
	if line == "" {
		return nil
	}
	hasSlash := false
	for i := 0; i < len(line); i++ {
		if line[i] == '/' && !isEscaped(line, i) {
			hasSlash = true
			break
		}
	}
	segments := splitGitSegments(line)
	if len(segments) == 0 {
		return nil
	}
	if caseInsensitive {
		for i := range segments {
			segments[i] = strings.ToLower(segments[i])
		}
	}
	return &gitPattern{
		negated:         negated,
		dirOnly:         dirOnly,
		anchored:        anchored,
		hasSlash:        hasSlash,
		caseInsensitive: caseInsensitive,
		segments:        segments,
		raw:             line,
	}
}

// trimUnescapedTrailingSpaces removes trailing spaces unless each is escaped by
// an odd number of backslashes.
func trimUnescapedTrailingSpaces(line string) string {
	end := len(line)
	for end > 0 && line[end-1] == ' ' {
		backslashes := 0
		for i := end - 2; i >= 0 && line[i] == '\\'; i-- {
			backslashes++
		}
		if backslashes%2 == 1 {
			break
		}
		end--
	}
	return line[:end]
}

func isEscaped(line string, index int) bool {
	backslashes := 0
	for i := index - 1; i >= 0 && line[i] == '\\'; i-- {
		backslashes++
	}
	return backslashes%2 == 1
}

func splitGitSegments(line string) []string {
	var segments []string
	start := 0
	for i := 0; i <= len(line); i++ {
		if i == len(line) || line[i] == '/' && !isEscaped(line, i) {
			segment := line[start:i]
			if segment == "" {
				return nil
			}
			segments = append(segments, normalizeClass(segment))
			start = i + 1
		}
	}
	return segments
}

// normalizeClass converts Git's [!...] class negation to path.Match's [^...].
func normalizeClass(segment string) string {
	var out []byte
	for i := 0; i < len(segment); i++ {
		if segment[i] == '[' && i+1 < len(segment) && segment[i+1] == '!' {
			out = append(out, '[', '^')
			i++
			continue
		}
		out = append(out, segment[i])
	}
	return string(out)
}

// matches applies the pattern to path. sourceDir is the directory containing
// the ignore file ("" for the workspace root).
func (p *gitPattern) matches(target, sourceDir string, isDir bool) bool {
	if p.dirOnly && !isDir {
		return false
	}
	if p.caseInsensitive {
		target = strings.ToLower(target)
		sourceDir = strings.ToLower(sourceDir)
	}
	if p.anchored || p.hasSlash {
		relative, ok := relativeToSource(target, sourceDir)
		if !ok || relative == "" {
			return false
		}
		return matchGitSegments(p.segments, splitPath(relative))
	}
	return matchGitSegment(p.segments[0], baseRel(target))
}

func relativeToSource(target, sourceDir string) (string, bool) {
	if sourceDir == "" {
		return target, true
	}
	if target == sourceDir || !isUnder(sourceDir, target) {
		return "", false
	}
	return target[len(sourceDir)+1:], true
}

func splitPath(rel string) []string {
	if rel == "" {
		return nil
	}
	var segments []string
	start := 0
	for i := 0; i <= len(rel); i++ {
		if i == len(rel) || rel[i] == '/' {
			segments = append(segments, rel[start:i])
			start = i + 1
		}
	}
	return segments
}

func matchGitSegments(pattern, candidate []string) bool {
	if len(pattern) == 0 {
		return len(candidate) == 0
	}
	if pattern[0] == "**" {
		// A trailing ** matches everything inside, not the directory itself.
		first := 0
		if len(pattern) == 1 {
			first = 1
		}
		for i := first; i <= len(candidate); i++ {
			if matchGitSegments(pattern[1:], candidate[i:]) {
				return true
			}
		}
		return false
	}
	if len(candidate) == 0 {
		return false
	}
	if !matchGitSegment(pattern[0], candidate[0]) {
		return false
	}
	return matchGitSegments(pattern[1:], candidate[1:])
}

func matchGitSegment(pattern, value string) bool {
	ok, err := path.Match(pattern, value)
	if err != nil {
		return pattern == value
	}
	return ok
}
