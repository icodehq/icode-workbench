package session

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"regexp"
)

var (
	sessionIDPattern      = regexp.MustCompile(`^ses_[0-9a-f]{32}$`)
	worktreeIDPattern     = regexp.MustCompile(`^wt_[0-9a-f]{32}$`)
	incarnationPattern    = regexp.MustCompile(`^inc_[0-9a-f]{32}$`)
	conversationIDPattern = regexp.MustCompile(`^cnv_[0-9a-f]{32}$`)
	repoIDPattern         = regexp.MustCompile(`^repo_[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
)

func defaultNewID(prefix string) string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		panic("session: crypto/rand failed: " + err.Error())
	}
	return prefix + hex.EncodeToString(raw[:])
}

func validRepoID(value string) bool { return repoIDPattern.MatchString(value) }

func branchForSession(sessionID string) string { return "icode/" + sessionID }

func validateGeneratedID(prefix, value string) error {
	var pattern *regexp.Regexp
	switch prefix {
	case "ses_":
		pattern = sessionIDPattern
	case "wt_":
		pattern = worktreeIDPattern
	case "inc_":
		pattern = incarnationPattern
	case "cnv_":
		pattern = conversationIDPattern
	default:
		return fmt.Errorf("%w: unknown id prefix", ErrInvalidRequest)
	}
	if !pattern.MatchString(value) {
		return fmt.Errorf("%w: invalid %s id", ErrInvalidRequest, prefix)
	}
	return nil
}
