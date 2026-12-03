package protocol

import (
	"crypto/rand"
	"encoding/hex"
	"strings"
)

// NewID returns a direction-prefixed random request ID.
func NewID(prefix string) string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("protocol: crypto/rand unavailable: " + err.Error())
	}
	return prefix + hex.EncodeToString(b[:])
}

// NewStreamID returns a new stream identifier.
func NewStreamID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("protocol: crypto/rand unavailable: " + err.Error())
	}
	return "str_" + hex.EncodeToString(b[:])
}

// ValidID reports whether id is a safe request ID.
func ValidID(id string) bool {
	if len(id) == 0 || len(id) > MaxIDBytes {
		return false
	}
	for i := 0; i < len(id); i++ {
		ch := id[i]
		if ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '-' || ch == '_' {
			continue
		}
		return false
	}
	return true
}

// ValidStreamID reports whether id is a well-formed stream identifier.
func ValidStreamID(id string) bool {
	if !strings.HasPrefix(id, "str_") || len(id) != len("str_")+32 {
		return false
	}
	for i := len("str_"); i < len(id); i++ {
		ch := id[i]
		if ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'f' {
			continue
		}
		return false
	}
	return true
}
