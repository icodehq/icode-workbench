package gitx

import (
	"errors"
	"regexp"
)

var (
	proxyFailurePattern   = regexp.MustCompile(`(?i)CONNECT tunnel failed|could not resolve proxy|proxy CONNECT aborted|ERR_PROXY_|ERR_TUNNEL_|ERR_SOCKS_|Received HTTP code 407|HTTP/\d(\.\d)? 407|status( code)? 407`)
	authFailurePattern    = regexp.MustCompile(`(?i)authentication failed|could not read (?:username|password)|terminal prompts disabled|permission denied|host key verification failed|no such identity|could not open a connection to your authentication agent|sign_and_send_pubkey|http basic: access denied|invalid username or password|repository not found|access denied|authentication required`)
	nonFastForwardPattern = regexp.MustCompile(`(?i)non-fast-forward|fetch first|Updates were rejected|\[rejected\]`)
	divergedPattern       = regexp.MustCompile(`(?i)Not possible to fast-forward|have diverged|diverged`)
)

// classifyNetworkFailure wraps a command error with a network sentinel. Proxy
// is checked first because a 407 body can contain auth vocabulary.
func classifyNetworkFailure(err error, operation string) error {
	if err == nil {
		return nil
	}
	var cmdErr *CommandError
	if !errors.As(err, &cmdErr) {
		return err
	}
	text := cmdErr.Stderr
	if proxyFailurePattern.MatchString(text) {
		return withSentinel(ErrProxy, err)
	}
	switch operation {
	case "pull":
		if divergedPattern.MatchString(text) {
			return withSentinel(ErrDiverged, err)
		}
	case "push":
		if nonFastForwardPattern.MatchString(text) {
			return withSentinel(ErrPushRejected, err)
		}
	}
	if authFailurePattern.MatchString(text) {
		return withSentinel(ErrAuth, err)
	}
	return withSentinel(ErrNetwork, err)
}
