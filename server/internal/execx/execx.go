// Package execx runs local commands with bounded output, deadlines, and
// cross-platform process-tree control.
//
// A non-zero exit status is a successful observation reported in Result, not
// an error. Only an invalid request, a failure to start, a timeout, a
// cancellation, or an internal failure is returned as an error.
package execx

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"
)

// Defaults applied when Options or Request leave a field zero.
const (
	DefaultTimeout            = 30 * time.Second
	DefaultStdoutBudget int64 = 2 << 20 // 2 MiB
	DefaultStderrBudget int64 = 4 << 10 // 4 KiB
)

// Request describes one command invocation.
type Request struct {
	// Dir is the absolute working directory for the command.
	Dir string
	// Argv is the command and its arguments. Argv[0] is resolved through
	// PATH/PATHEXT unless it already names a path.
	Argv []string
	// Env overrides individual variables on top of Options.BaseEnv.
	Env map[string]string
	// UnsetEnv removes variables from the merged environment. Names follow the
	// same case rules as LookupEnv (case-insensitive on Windows).
	UnsetEnv []string
	// Stdin is fed to the child; nil means immediate EOF.
	Stdin []byte
	// Timeout bounds the run. Zero selects Options.DefaultTimeout; there is
	// no unbounded mode.
	Timeout time.Duration
	// StdoutBudget is the maximum number of stdout bytes retained. Zero
	// selects Options.DefaultStdoutBudget.
	StdoutBudget int64
	// StderrBudget is the number of trailing stderr bytes retained. Zero
	// selects Options.DefaultStderrBudget.
	StderrBudget int64
}

// TruncationReason identifies why a Result's output was cut short.
type TruncationReason string

const (
	TruncationNone   TruncationReason = ""
	TruncationStdout TruncationReason = "stdout_budget"
)

// Result is the outcome of a command that started, whether or not it
// succeeded.
type Result struct {
	// Stdout is the captured stdout. When Truncated is true it is the
	// UTF-8-safe prefix that fits the budget.
	Stdout string
	// StderrTail is the last StderrBudget bytes of stderr, with a leading
	// partial UTF-8 rune removed when the tail begins mid-rune.
	StderrTail string
	// ExitCode is the exit status; -1 when the process was terminated by a
	// signal (Unix) or when the status is unknown.
	ExitCode int
	// Signal is the signal that terminated the process, if any.
	Signal os.Signal
	// Truncated reports that stdout exceeded its budget.
	Truncated bool
	// TruncationReason names the budget that was exceeded.
	TruncationReason TruncationReason
	// Duration is the wall-clock time spent in Run, including output drain.
	Duration time.Duration
}

// Runner executes commands.
type Runner interface {
	Run(ctx context.Context, req Request) (Result, error)
}

// StreamHandlers receives command output as it arrives from RunStream.
//
// Each handler runs synchronously and serially for its stream; stdout and
// stderr handlers may run concurrently. A handler must not retain p after
// returning. Returning an error stops the process tree and is returned from
// RunStream; panics are recovered and reported as *InternalError.
type StreamHandlers struct {
	// Stdout is called with stdout chunks; nil discards the stream.
	Stdout func(p []byte) error
	// Stderr is called with stderr chunks; nil discards the stream.
	Stderr func(p []byte) error
}

// StreamResult is the outcome of a streamed command. Captured stdout is not
// retained; StderrTail holds the last DefaultStderrBudget bytes of stderr.
type StreamResult struct {
	// ExitCode is the exit status; -1 when terminated by a signal or unknown.
	ExitCode int
	// Signal is the signal that terminated the process, if any.
	Signal os.Signal
	// Duration is the wall-clock time spent in RunStream.
	Duration time.Duration
	// StderrTail is the bounded tail of stderr for diagnostics.
	StderrTail string
}

// StreamRunner is an optional Runner extension. Runners that cannot stream
// simply do not implement it.
type StreamRunner interface {
	RunStream(ctx context.Context, req Request, handlers StreamHandlers) (StreamResult, error)
}

// Options configures a Local runner.
type Options struct {
	// BaseEnv is the environment every command starts from. Nil inherits
	// os.Environ() at each Run; a non-nil empty slice runs with an empty
	// environment (callers on Windows should include SystemRoot).
	BaseEnv []string
	// DefaultTimeout applies when Request.Timeout is zero.
	DefaultTimeout time.Duration
	// DefaultStdoutBudget applies when Request.StdoutBudget is zero.
	DefaultStdoutBudget int64
	// DefaultStderrBudget applies when Request.StderrBudget is zero.
	DefaultStderrBudget int64
}

// Local is a Runner that executes commands as child processes of the current
// process. It is safe for concurrent use.
type Local struct {
	baseEnv             []string
	defaultTimeout      time.Duration
	defaultStdoutBudget int64
	defaultStderrBudget int64
}

// NewLocal returns a runner configured by opts.
func NewLocal(opts Options) (*Local, error) {
	if opts.DefaultTimeout < 0 {
		return nil, invalid("Options.DefaultTimeout", "must not be negative")
	}
	if opts.DefaultStdoutBudget < 0 {
		return nil, invalid("Options.DefaultStdoutBudget", "must not be negative")
	}
	if opts.DefaultStderrBudget < 0 {
		return nil, invalid("Options.DefaultStderrBudget", "must not be negative")
	}
	l := &Local{
		defaultTimeout:      opts.DefaultTimeout,
		defaultStdoutBudget: opts.DefaultStdoutBudget,
		defaultStderrBudget: opts.DefaultStderrBudget,
	}
	if l.defaultTimeout == 0 {
		l.defaultTimeout = DefaultTimeout
	}
	if l.defaultStdoutBudget == 0 {
		l.defaultStdoutBudget = DefaultStdoutBudget
	}
	if l.defaultStderrBudget == 0 {
		l.defaultStderrBudget = DefaultStderrBudget
	}
	if opts.BaseEnv != nil {
		l.baseEnv = make([]string, len(opts.BaseEnv))
		copy(l.baseEnv, opts.BaseEnv)
	}
	return l, nil
}

var (
	// ErrInvalidRequest marks a Request or Options value that cannot be
	// executed.
	ErrInvalidRequest = errors.New("execx: invalid request")
	// ErrStart marks a failure to resolve or start the command.
	ErrStart = errors.New("execx: process start failed")
	// ErrTimeout marks a run stopped by its request timeout or a context
	// deadline.
	ErrTimeout = errors.New("execx: command timed out")
	// ErrCanceled marks a run stopped by context cancellation.
	ErrCanceled = errors.New("execx: command canceled")
	// ErrInternal marks an unexpected wait or copy failure.
	ErrInternal = errors.New("execx: internal failure")
)

// InvalidRequestError reports which field of a request is invalid.
type InvalidRequestError struct {
	Field  string
	Reason string
}

func (e *InvalidRequestError) Error() string {
	return fmt.Sprintf("execx: invalid request: %s: %s", e.Field, e.Reason)
}

// Is reports errors.Is(err, ErrInvalidRequest).
func (e *InvalidRequestError) Is(target error) bool { return target == ErrInvalidRequest }

// StartError reports a command that could not be resolved or started.
type StartError struct {
	Path string
	Err  error
}

func (e *StartError) Error() string {
	return fmt.Sprintf("execx: start %q: %v", e.Path, e.Err)
}

// Unwrap returns the underlying start failure.
func (e *StartError) Unwrap() error { return e.Err }

// Is reports errors.Is(err, ErrStart).
func (e *StartError) Is(target error) bool { return target == ErrStart }

// TimeoutError reports a run stopped by its deadline.
type TimeoutError struct {
	Timeout time.Duration
	// Cause is the context error when a context deadline fired; nil for the
	// request timer.
	Cause error
}

func (e *TimeoutError) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("execx: command timed out after %s: %v", e.Timeout, e.Cause)
	}
	return fmt.Sprintf("execx: command timed out after %s", e.Timeout)
}

// Unwrap returns the context error that fired the timeout, if any.
func (e *TimeoutError) Unwrap() error { return e.Cause }

// Is reports errors.Is(err, ErrTimeout).
func (e *TimeoutError) Is(target error) bool { return target == ErrTimeout }

// CanceledError reports a run stopped by context cancellation.
type CanceledError struct {
	Cause error
}

func (e *CanceledError) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("execx: command canceled: %v", e.Cause)
	}
	return "execx: command canceled"
}

// Unwrap returns the context error (usually context.Canceled).
func (e *CanceledError) Unwrap() error { return e.Cause }

// Is reports errors.Is(err, ErrCanceled).
func (e *CanceledError) Is(target error) bool { return target == ErrCanceled }

// InternalError reports an unexpected failure after the process started.
type InternalError struct {
	Err error
}

func (e *InternalError) Error() string {
	return fmt.Sprintf("execx: internal failure: %v", e.Err)
}

// Unwrap returns the underlying failure.
func (e *InternalError) Unwrap() error { return e.Err }

// Is reports errors.Is(err, ErrInternal).
func (e *InternalError) Is(target error) bool { return target == ErrInternal }
