package activity

import (
	"errors"
	"fmt"
)

var (
	// ErrInvalidOptions reports a bad Service configuration.
	ErrInvalidOptions = errors.New("activity: invalid options")
	// ErrInvalidSpec reports a bad session specification.
	ErrInvalidSpec = errors.New("activity: invalid spec")
	// ErrInvalidEvent reports a malformed hook or plugin event.
	ErrInvalidEvent = errors.New("activity: invalid event")
	// ErrUnavailable reports an optional source that cannot be installed.
	ErrUnavailable = errors.New("activity: source unavailable")
)

// OptionsError describes a rejected Service option.
type OptionsError struct {
	Field  string
	Reason string
}

func (e *OptionsError) Error() string {
	return fmt.Sprintf("activity: option %s: %s", e.Field, e.Reason)
}

func (e *OptionsError) Unwrap() error { return ErrInvalidOptions }

// SpecError describes a rejected session spec.
type SpecError struct {
	Field  string
	Reason string
}

func (e *SpecError) Error() string {
	return fmt.Sprintf("activity: spec %s: %s", e.Field, e.Reason)
}

func (e *SpecError) Unwrap() error { return ErrInvalidSpec }

// EventError describes a rejected hook/plugin event.
type EventError struct {
	Field  string
	Reason string
}

func (e *EventError) Error() string {
	return fmt.Sprintf("activity: event %s: %s", e.Field, e.Reason)
}

func (e *EventError) Unwrap() error { return ErrInvalidEvent }
