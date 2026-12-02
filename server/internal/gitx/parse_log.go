package gitx

import (
	"strconv"
	"strings"
)

// parseLogOutput parses the custom log format (fields separated by 0x1f,
// records by 0x1e).
func parseLogOutput(output string) []LogEntry {
	records := strings.Split(output, "\x1e")
	entries := make([]LogEntry, 0, len(records))
	for _, record := range records {
		record = strings.TrimPrefix(record, "\r\n")
		record = strings.TrimPrefix(record, "\n")
		if record == "" {
			continue
		}
		fields := strings.Split(record, "\x1f")
		if len(fields) != 8 {
			continue
		}
		oid := fields[0]
		if oid == "" {
			continue
		}
		authoredAt, _ := strconv.ParseInt(fields[5], 10, 64)
		entries = append(entries, LogEntry{
			OID:         oid,
			ShortOID:    firstNonEmpty(fields[1], oid),
			Parents:     splitSpaceList(fields[2]),
			Author:      fields[3],
			AuthorEmail: fields[4],
			AuthoredAt:  authoredAt,
			Refs:        splitCommaList(fields[6]),
			Subject:     fields[7],
		})
	}
	return entries
}

type commitMetadata struct {
	OID         string
	ShortOID    string
	Parents     []string
	Author      string
	AuthorEmail string
	AuthoredAt  int64
	Subject     string
	Body        string
}

// parseCommitMetadata parses the NUL-separated show format.
func parseCommitMetadata(output string) *commitMetadata {
	fields := strings.Split(output, "\x00")
	if len(fields) < 8 {
		return nil
	}
	oid := fields[0]
	if oid == "" {
		return nil
	}
	authoredAt, _ := strconv.ParseInt(fields[5], 10, 64)
	return &commitMetadata{
		OID:         oid,
		ShortOID:    firstNonEmpty(fields[1], oid),
		Parents:     splitSpaceList(fields[2]),
		Author:      fields[3],
		AuthorEmail: fields[4],
		AuthoredAt:  authoredAt,
		Subject:     fields[6],
		Body:        strings.TrimRight(strings.Join(fields[7:], "\x00"), " \t\r\n"),
	}
}

func firstNonEmpty(value, fallback string) string {
	if value != "" {
		return value
	}
	if len(fallback) > 7 {
		return fallback[:7]
	}
	return fallback
}

func splitSpaceList(value string) []string {
	if value == "" {
		return nil
	}
	parts := strings.Split(value, " ")
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		if part != "" {
			result = append(result, part)
		}
	}
	return result
}

func splitCommaList(value string) []string {
	if value == "" {
		return nil
	}
	parts := strings.Split(value, ",")
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			result = append(result, part)
		}
	}
	return result
}
