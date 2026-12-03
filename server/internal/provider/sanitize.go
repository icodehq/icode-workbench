package provider

import (
	"io"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	probeBodyCap     = 2 << 10
	probeMessageCap  = 300
	probeMessageMax  = 500
	safeKeyBodyLimit = 1024
)

var (
	skTokenPattern     = regexp.MustCompile(`sk-[A-Za-z0-9_-]{6,}`)
	bearerPattern      = regexp.MustCompile(`(?i)Bearer\s+[^\s"']+`)
	urlCredsPattern    = regexp.MustCompile(`(?i)\b(https?|socks4|socks5h?)://[^\s/@]+@`)
	controlCharPattern = regexp.MustCompile(`[\x00-\x1f\x7f]`)
	whitespacePattern  = regexp.MustCompile(`\s+`)
)

func readCapped(r io.Reader, limit int64) (string, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit))
	return string(data), err
}

// sanitizeMessage removes the configured key and common credential shapes from
// provider output. It never returns headers or unbounded text.
func sanitizeMessage(value, key string) string {
	if key != "" && len(key) <= safeKeyBodyLimit {
		value = strings.ReplaceAll(value, key, redacted)
	}
	value = skTokenPattern.ReplaceAllString(value, "sk-…")
	value = bearerPattern.ReplaceAllString(value, "Bearer …")
	value = urlCredsPattern.ReplaceAllString(value, "${1}://***@")
	value = controlCharPattern.ReplaceAllString(value, " ")
	value = whitespacePattern.ReplaceAllString(value, " ")
	value = strings.TrimSpace(value)
	return truncateRunes(value, probeMessageCap)
}

func truncateRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
