package session

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"regexp"
)

var (
	sessionIDPattern      = regexp.MustCompile(`^ses_[0-9a-f]{32}$`)
	incarnationPattern    = regexp.MustCompile(`^inc_[0-9a-f]{32}$`)
	conversationIDPattern = regexp.MustCompile(`^cnv_[0-9a-f]{32}$`)
	turnIDPattern         = regexp.MustCompile(`^trn_[0-9a-f]{32}$`)
	queueIDPattern        = regexp.MustCompile(`^que_[0-9a-f]{32}$`)
	attachmentIDPattern   = regexp.MustCompile(`^att_[0-9a-f]{32}$`)
)

func defaultNewID(prefix string) string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		panic("session: crypto/rand failed: " + err.Error())
	}
	return prefix + hex.EncodeToString(raw[:])
}

func validateGeneratedID(prefix, value string) error {
	var pattern *regexp.Regexp
	switch prefix {
	case "ses_":
		pattern = sessionIDPattern
	case "inc_":
		pattern = incarnationPattern
	case "cnv_":
		pattern = conversationIDPattern
	case "trn_":
		pattern = turnIDPattern
	case "que_":
		pattern = queueIDPattern
	case "att_":
		pattern = attachmentIDPattern
	default:
		return fmt.Errorf("%w: unknown id prefix", ErrInvalidRequest)
	}
	if !pattern.MatchString(value) {
		return fmt.Errorf("%w: invalid %s id", ErrInvalidRequest, prefix)
	}
	return nil
}
