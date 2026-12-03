package harness

import (
	"errors"
	"strings"
)

// ErrCreateToken means a create recipe needs a conversation token.
var ErrCreateToken = errors.New("harness: create token is required")

// ResumePlan expands the resume recipe for a stored token.
//
// A non-empty token with a token recipe returns the expanded args and true. If
// there is no token, or the token recipe is absent, a fallback recipe still
// returns true. Otherwise the harness cannot claim a resumed conversation and
// ResumePlan returns nil, false.
func (d Definition) ResumePlan(token string) ([]string, bool) {
	if token != "" && len(d.ResumeArgs) > 0 {
		args := make([]string, len(d.ResumeArgs))
		for i, arg := range d.ResumeArgs {
			args[i] = strings.ReplaceAll(arg, "$TOKEN", token)
		}
		return args, true
	}
	if len(d.FallbackArgs) > 0 {
		return cloneStrings(d.FallbackArgs), true
	}
	return nil, false
}

// CreatePlan expands the create recipe for a new conversation token.
func (d Definition) CreatePlan(token string) ([]string, error) {
	if len(d.CreateArgs) == 0 {
		return nil, nil
	}
	if token == "" {
		return nil, ErrCreateToken
	}
	args := make([]string, len(d.CreateArgs))
	for i, arg := range d.CreateArgs {
		args[i] = strings.ReplaceAll(arg, "$TOKEN", token)
	}
	return args, nil
}
