// Package protocol defines the host control-plane wire protocol shared by
// icode-api and icodelet: JSON-RPC 2.0 envelopes, DTOs, and the WebSocket
// connection used to multiplex requests, notifications, and streams.
//
// The package deliberately does not import session, provider, or any other
// runtime package. Both binaries can link it without pulling host runtime code
// into the control plane.
package protocol

import (
	"encoding/json"
	"fmt"
)

const (
	// Version is the current host protocol version.
	Version = 3
	// LegacyVersion is the protocol spoken by v0.102/v0.103 hosts and APIs.
	// New peers keep the legacy field at this version so old APIs accept the
	// hello while also advertising the supported interval.
	LegacyVersion = 2
	// MinSupportedVersion is the oldest host protocol the API accepts.
	MinSupportedVersion = 2
	// Subprotocol remains the v2 WebSocket subprotocol for wire compatibility;
	// the negotiated protocol lives in the hello exchange.
	Subprotocol = "icode-host.v2"

	// MaxFrameBytes is the largest WebSocket message accepted or sent.
	MaxFrameBytes = 8 << 20
	// MaxControlBytes bounds method params/results other than terminal data.
	// File reads and writes carry up to 2 MiB of UTF-8 text, and preview/range
	// results carry up to 4 MiB of raw binary as base64; 6 MiB stays below
	// MaxFrameBytes.
	MaxControlBytes = 6 << 20
	// MaxTerminalInputBytes bounds decoded terminal input.
	MaxTerminalInputBytes = 64 << 10
	// MaxSnapshotBytes bounds a decoded terminal snapshot.
	MaxSnapshotBytes = 4 << 20
	// MaxIDBytes bounds request and stream identifiers.
	MaxIDBytes = 64
)

// JSON-RPC 2.0 reserved error codes.
const (
	CodeParseError     = -32700
	CodeInvalidRequest = -32600
	CodeMethodNotFound = -32601
	CodeInvalidParams  = -32602
	CodeInternalError  = -32603
	// CodeApplication is the base code for application errors. The stable
	// machine-readable code lives in ErrorData.Code.
	CodeApplication = -32000
)

// Request is a JSON-RPC 2.0 request.
type Request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      string          `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

// Response is a JSON-RPC 2.0 response.
type Response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      string          `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

// Notification is a JSON-RPC 2.0 notification (no ID, no response).
type Notification struct {
	JSONRPC string          `json:"jsonrpc"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

// RPCError is a JSON-RPC error. Data carries a stable application code.
type RPCError struct {
	Code    int        `json:"code"`
	Message string     `json:"message"`
	Data    *ErrorData `json:"data,omitempty"`
}

// ErrorData carries the stable application error code and optional structured
// details (for example the current ETag of a file that changed on disk).
type ErrorData struct {
	Code      string          `json:"code"`
	Retryable bool            `json:"retryable,omitempty"`
	Details   json.RawMessage `json:"details,omitempty"`
}

func (e *RPCError) Error() string {
	if e == nil {
		return ""
	}
	if e.Data != nil && e.Data.Code != "" {
		return fmt.Sprintf("%s: %s", e.Data.Code, e.Message)
	}
	return e.Message
}

// Errorf builds an application error with a stable code.
func Errorf(code, message string) *RPCError {
	return &RPCError{
		Code:    CodeApplication,
		Message: message,
		Data:    &ErrorData{Code: code},
	}
}

// ErrorfWithDetails builds an application error carrying structured details.
func ErrorfWithDetails(code, message string, details any) *RPCError {
	data, err := json.Marshal(details)
	if err != nil {
		return Errorf(code, message)
	}
	return &RPCError{
		Code:    CodeApplication,
		Message: message,
		Data:    &ErrorData{Code: code, Details: data},
	}
}

// RetryableErrorf builds a retryable application error.
func RetryableErrorf(code, message string) *RPCError {
	return &RPCError{
		Code:    CodeApplication,
		Message: message,
		Data:    &ErrorData{Code: code, Retryable: true},
	}
}

// InvalidParamsError builds a JSON-RPC invalid-params error.
func InvalidParamsError(message string) *RPCError {
	return &RPCError{Code: CodeInvalidParams, Message: message}
}

// InternalError builds a JSON-RPC internal error.
func InternalError(message string) *RPCError {
	return &RPCError{Code: CodeInternalError, Message: message}
}

// StreamEvent is one multiplexed stream event carried by a stream.event
// notification.
type StreamEvent struct {
	StreamID string          `json:"streamId"`
	Type     string          `json:"type"`
	Payload  json.RawMessage `json:"payload,omitempty"`
}

// Stream event type names.
const (
	StreamTerminalSnapshot     = "terminal.snapshot"
	StreamTerminalSnapshotDone = "terminal.snapshotDone"
	StreamTerminalData         = "terminal.data"
	StreamRepoProgress         = "repo.progress"
	StreamRepoDone             = "repo.done"
	StreamRepoFailed           = "repo.failed"
	StreamRepoCancelled        = "repo.cancelled"
	StreamTerminalLagged       = "terminal.lagged"
	StreamTerminalExit         = "terminal.exit"

	StreamSessionState    = "session.state"
	StreamSessionActivity = "session.activity"
	StreamSessionRemoved  = "session.removed"
	StreamSessionLagged   = "session.lagged"

	StreamHostEvent   = "host.event"
	StreamFileChanged = "file.changed"
)
