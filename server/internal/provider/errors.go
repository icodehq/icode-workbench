package provider

import (
	"errors"
	"fmt"
)

var (
	// ErrInvalidConfig marks a Config that cannot be used.
	ErrInvalidConfig = errors.New("provider: invalid config")
	// ErrInvalidOptions marks unusable MaterializerOptions.
	ErrInvalidOptions = errors.New("provider: invalid options")
	// ErrInvalidPlan marks a nil or malformed Plan.
	ErrInvalidPlan = errors.New("provider: invalid plan")
	// ErrPlanMismatch marks a Plan built for different config values.
	ErrPlanMismatch = errors.New("provider: plan does not match config")
	// ErrUnsafePath marks a generated path that would escape the provider root
	// or traverse a symlink.
	ErrUnsafePath = errors.New("provider: unsafe path")
	// ErrMaterialize marks a required generated-file failure.
	ErrMaterialize = errors.New("provider: materialize failed")
	// ErrNilContext marks a nil context passed to a network or cancellable API.
	ErrNilContext = errors.New("provider: nil context")
)

// ConfigError reports a field-level configuration problem without values.
type ConfigError struct {
	Field  string
	Reason string
}

func (e *ConfigError) Error() string {
	return fmt.Sprintf("provider: invalid config: %s: %s", e.Field, e.Reason)
}

// Is reports errors.Is(err, ErrInvalidConfig).
func (e *ConfigError) Is(target error) bool { return target == ErrInvalidConfig }

// OptionsError reports a field-level MaterializerOptions problem.
type OptionsError struct {
	Field  string
	Reason string
}

func (e *OptionsError) Error() string {
	return fmt.Sprintf("provider: invalid options: %s: %s", e.Field, e.Reason)
}

// Is reports errors.Is(err, ErrInvalidOptions).
func (e *OptionsError) Is(target error) bool { return target == ErrInvalidOptions }

// MaterializeError reports a required filesystem failure. It contains a path
// and the underlying error, never file contents or a key.
type MaterializeError struct {
	Path string
	Err  error
}

func (e *MaterializeError) Error() string {
	return fmt.Sprintf("provider: materialize %q: %v", e.Path, e.Err)
}

func (e *MaterializeError) Unwrap() error { return e.Err }

// Is reports errors.Is(err, ErrMaterialize).
func (e *MaterializeError) Is(target error) bool { return target == ErrMaterialize }
