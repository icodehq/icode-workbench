package protocol

import "errors"

// Stable application error codes. They are carried in ErrorData.Code and are
// safe to expose to clients.
const (
	ErrUnauthorized        = "unauthorized"
	ErrForbidden           = "forbidden"
	ErrHostOffline         = "host_offline"
	ErrHostTimeout         = "host_timeout"
	ErrHostBusy            = "host_busy"
	ErrAPIBusy             = "api_busy"
	ErrAPIOffline          = "api_offline"
	ErrInvalidRequest      = "invalid_request"
	ErrSessionNotFound     = "session_not_found"
	ErrSessionLive         = "session_live"
	ErrSessionStarting     = "session_starting"
	ErrSessionNotLive      = "session_not_live"
	ErrTerminalUnavailable = "terminal_unavailable"
	ErrStaleIncarnation    = "stale_incarnation"
	ErrInputLeaseHeld      = "input_lease_held"
	ErrProviderNotFound    = "provider_not_found"
	ErrProviderInvalid     = "provider_invalid"
	ErrProviderResolve     = "provider_resolve_failed"
	ErrHostCapacity        = "host_capacity"
	ErrLaunchFailed        = "launch_failed"
	ErrUnsupportedVersion  = "unsupported_version"
	ErrRateLimited         = "rate_limited"
	ErrStreamNotFound      = "stream_not_found"
	ErrStreamCanceled      = "stream_canceled"
	ErrInternal            = "internal"
	ErrProtocol            = "protocol_error"
)

// Connection and queue errors.
var (
	ErrClosed       = errors.New("protocol: connection closed")
	ErrBackpressure = errors.New("protocol: send queue full")
)

// IsRPCError reports whether err is a protocol RPC error.
func IsRPCError(err error) bool {
	var target *RPCError
	return errors.As(err, &target)
}
