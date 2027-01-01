// Package globx implements the small glob dialect used by the file search
// include/exclude filters: `*`, `**`, `?`, trailing `/`, leading `!`, and
// basename matching when a pattern contains no slash.
package globx

import (
	"regexp"
	"strings"
	"sync"
)

var (
	cacheMu sync.Mutex
	cache   = map[string]*regexp.Regexp{}
)

func compile(pattern string) *regexp.Regexp {
	cacheMu.Lock()
	defer cacheMu.Unlock()
	if compiled, ok := cache[pattern]; ok {
		return compiled
	}
	expression := globToRegex(pattern)
	compiled, err := regexp.Compile(expression)
	if err != nil {
		compiled = regexp.MustCompile(`^$`)
	}
	cache[pattern] = compiled
	return compiled
}

func globToRegex(pattern string) string {
	var builder strings.Builder
	builder.WriteString("^")
	// Iterate runes, not bytes: string(byte) converts the byte value to a
	// rune, which mangles every multi-byte character in the pattern
	// (the UTF-8 bytes of é would become Ã© in the expression).
	runes := []rune(pattern)
	for index := 0; index < len(runes); index++ {
		character := runes[index]
		switch character {
		case '*':
			if index+1 < len(runes) && runes[index+1] == '*' {
				index += 1
				if index+1 < len(runes) && runes[index+1] == '/' {
					index += 1
					builder.WriteString("(?:.*/)?")
				} else {
					builder.WriteString(".*")
				}
				continue
			}
			builder.WriteString("[^/]*")
		case '?':
			builder.WriteString("[^/]")
		case '/':
			builder.WriteString("/")
		default:
			builder.WriteString(regexp.QuoteMeta(string(character)))
		}
	}
	builder.WriteString("$")
	return builder.String()
}

func normalize(pattern string) string {
	pattern = strings.TrimSpace(pattern)
	pattern = strings.TrimPrefix(pattern, "./")
	if strings.HasSuffix(pattern, "/") {
		pattern += "**"
	}
	return pattern
}

// Match reports whether one pattern matches a worktree-relative path. A
// pattern without a slash matches the path's basename.
func Match(pattern, path string) bool {
	pattern = normalize(pattern)
	if pattern == "" {
		return false
	}
	if !strings.Contains(pattern, "/") {
		base := path
		if index := strings.LastIndexByte(base, '/'); index >= 0 {
			base = base[index+1:]
		}
		return compile(pattern).MatchString(base)
	}
	return compile(pattern).MatchString(path)
}

func matchesWithAncestors(pattern, path string) bool {
	if Match(pattern, path) {
		return true
	}
	for index := strings.IndexByte(path, '/'); index >= 0; index = strings.IndexByte(path, '/') {
		path = path[:index]
		if Match(pattern, path) {
			return true
		}
	}
	return false
}

// MatchAny applies patterns in order with last-match-wins negation semantics.
// ancestorAware also tests every ancestor directory, so an excluded folder
// excludes its contents.
func MatchAny(patterns []string, path string, ancestorAware bool) bool {
	matched := false
	for _, raw := range patterns {
		pattern := strings.TrimSpace(raw)
		if pattern == "" {
			continue
		}
		negated := strings.HasPrefix(pattern, "!")
		if negated {
			pattern = strings.TrimSpace(pattern[1:])
		}
		hit := Match(pattern, path)
		if !hit && ancestorAware {
			hit = matchesWithAncestors(pattern, path)
		}
		if hit {
			matched = !negated
		}
	}
	return matched
}
