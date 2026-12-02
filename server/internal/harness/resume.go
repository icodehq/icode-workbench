package harness

import "strings"

// ResumePlan expands the resume recipe for a stored token.
//
// A non-empty token with a token recipe returns the expanded args and true. If
// there is no token, or the token recipe is absent, a fallback recipe still
// returns true. Otherwise the harness cannot claim a resumed conversation and
// ResumePlan returns nil, false.
func (d Definition) ResumePlan(token string) ([]string, bool) {
	if d.UserShell {
		return nil, false
	}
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
