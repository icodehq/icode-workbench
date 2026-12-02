package gitx

import (
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var blameHeaderPattern = regexp.MustCompile(`^([0-9a-fA-F]{40,64}) (\d+) (\d+)(?: \d+)?$`)

// parseBlamePorcelain parses `git blame --line-porcelain` output.
func parseBlamePorcelain(output string) []BlameLine {
	lines := make([]BlameLine, 0, 256)
	var current *BlameLine
	finalLine := 0

	commit := func() {
		if current == nil {
			return
		}
		if finalLine > 0 {
			current.Line = finalLine
			current.Committed = !allZeroOID(current.OID)
			if current.Author == "" {
				current.Author = "Unknown"
			}
			lines = append(lines, *current)
		}
		current = nil
		finalLine = 0
	}

	for _, rawLine := range strings.Split(output, "\n") {
		line := strings.TrimSuffix(rawLine, "\r")
		if match := blameHeaderPattern.FindStringSubmatch(line); match != nil {
			commit()
			current = &BlameLine{OID: match[1]}
			finalLine, _ = strconv.Atoi(match[2])
			continue
		}
		if current == nil {
			continue
		}
		if strings.HasPrefix(line, "\t") {
			commit()
			continue
		}
		switch {
		case strings.HasPrefix(line, "author "):
			current.Author = line[len("author "):]
		case strings.HasPrefix(line, "author-time "):
			current.AuthorTime, _ = strconv.ParseInt(line[len("author-time "):], 10, 64)
		case strings.HasPrefix(line, "summary "):
			current.Summary = line[len("summary "):]
		}
	}
	commit()
	sort.SliceStable(lines, func(i, j int) bool { return lines[i].Line < lines[j].Line })
	return lines
}

func allZeroOID(oid string) bool {
	if oid == "" {
		return true
	}
	for _, r := range oid {
		if r != '0' {
			return false
		}
	}
	return true
}
