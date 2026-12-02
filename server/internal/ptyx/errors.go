package ptyx

import (
	"errors"
	"fmt"
	"strings"
)

// Sentinels for errors.Is. Errors that describe an outcome the caller can
// expect (a process exit, a held input lease) are sentinels or typed values,
// not wrapped OS errors.
var (
	ErrUnsupported     = errors.New("ptyx: unsupported platform")
	ErrManagerClosed   = errors.New("ptyx: manager closed")
	ErrSessionClosed   = errors.New("ptyx: session closed")
	ErrSessionExited   = errors.New("ptyx: process exited")
	ErrSessionExists   = errors.New("ptyx: session already exists")
	ErrSessionNotFound = errors.New("ptyx: session not found")
	ErrSessionLimit    = errors.New("ptyx: session limit reached")
	ErrInputLeaseHeld  = errors.New("ptyx: input lease held by another client")
	ErrInvalidConfig   = errors.New("ptyx: invalid config")
	ErrKillTimeout     = errors.New("ptyx: process did not exit after kill")
)

// ConfigError reports an invalid Config, Spec, or clientID before anything is
// started. Field names the rejected field; Reason is caller-safe.
type ConfigError struct {
	Field  string
	Reason string
}

func (e *ConfigError) Error() string {
	return "ptyx: invalid " + e.Field + ": " + e.Reason
}

func (e *ConfigError) Unwrap() error { return ErrInvalidConfig }

// StartError reports that a command could not be resolved or started. Argv is
// the caller's argv, not the resolved one.
type StartError struct {
	Argv []string
	Err  error
}

func (e *StartError) Error() string {
	return fmt.Sprintf("ptyx: start %q: %v", strings.Join(e.Argv, " "), e.Err)
}

func (e *StartError) Unwrap() error { return e.Err }
