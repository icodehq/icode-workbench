package execx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// waitDelay bounds the wait for output pipes after the child exits. Without it
// a detached grandchild holding stdout keeps Wait blocked forever.
const waitDelay = 5 * time.Second

const (
	verdictNone = iota
	verdictTimeout
	verdictCanceled
)

// Run executes one command. A non-zero exit is a Result with a nil error.
func (l *Local) Run(ctx context.Context, req Request) (Result, error) {
	if err := validateRequest(ctx, req); err != nil {
		return Result{}, err
	}
	timeout, stdoutBudget, stderrBudget := l.defaults(req)

	stdout := newStdoutCapture(stdoutBudget, nil)
	stderr := newTailCapture(stderrBudget)
	overflow := make(chan struct{})
	var overflowOnce sync.Once
	stdout.notify = func() { overflowOnce.Do(func() { close(overflow) }) }

	ex, err := l.execute(ctx, req, timeout, stdout, stderr, overflow)
	if err != nil {
		return Result{}, err
	}
	res := Result{
		Stdout:     stdout.String(),
		StderrTail: stderr.Tail(),
		ExitCode:   ex.exitCode(),
		Signal:     ex.signal(),
		Duration:   ex.duration,
	}
	if stdout.Truncated() {
		res.Truncated = true
		res.TruncationReason = TruncationStdout
	}
	if verdictErr := ex.verdictError(); verdictErr != nil {
		return res, verdictErr
	}
	if ex.waitErr != nil && !isExpectedWaitError(ex.waitErr) {
		return res, &InternalError{Err: ex.waitErr}
	}
	return res, nil
}

// RunStream executes one command, delivering output to handlers as it arrives.
//
// Stdout and stderr handlers run synchronously and serially per stream; the two
// streams may run concurrently. A handler must not block indefinitely and must
// not retain p after returning. Returning an error stops the process tree and
// is returned from RunStream; a panic is recovered, kills the tree, and returns
// an *InternalError. Output budgets are ignored in stream mode; a bounded
// stderr tail is still retained in the result for diagnostics.
func (l *Local) RunStream(ctx context.Context, req Request, handlers StreamHandlers) (StreamResult, error) {
	if err := validateRequest(ctx, req); err != nil {
		return StreamResult{}, err
	}
	timeout, _, _ := l.defaults(req)

	abort := make(chan struct{})
	var abortOnce sync.Once
	trigger := func() { abortOnce.Do(func() { close(abort) }) }
	stdoutSink := &streamSink{handler: handlers.Stdout, abort: trigger}
	stderrSink := &streamSink{handler: handlers.Stderr, abort: trigger}
	stderrTail := newTailCapture(DefaultStderrBudget)

	ex, err := l.execute(ctx, req, timeout, stdoutSink, io.MultiWriter(stderrTail, stderrSink), abort)
	if err != nil {
		return StreamResult{}, err
	}
	res := StreamResult{
		ExitCode:   ex.exitCode(),
		Signal:     ex.signal(),
		Duration:   ex.duration,
		StderrTail: stderrTail.Tail(),
	}
	if verdictErr := ex.verdictError(); verdictErr != nil {
		return res, verdictErr
	}
	if handlerErr := stdoutSink.Err(); handlerErr != nil {
		return res, handlerErr
	}
	if handlerErr := stderrSink.Err(); handlerErr != nil {
		return res, handlerErr
	}
	if ex.waitErr != nil && !isExpectedWaitError(ex.waitErr) {
		return res, &InternalError{Err: ex.waitErr}
	}
	return res, nil
}

// execute starts the command, wires the timers and termination paths, waits,
// and returns the raw outcome. Callers convert it to Result or StreamResult.
func (l *Local) execute(ctx context.Context, req Request, timeout time.Duration, stdoutW, stderrW io.Writer, abort <-chan struct{}) (execution, error) {
	if err := ctx.Err(); err != nil {
		return execution{}, contextError(err, timeout)
	}

	base := l.baseEnv
	if base == nil {
		base = os.Environ()
	}
	env := MergeEnv(base, req.Env)
	env = applyUnsetEnv(env, req.UnsetEnv, runtime.GOOS == "windows")

	resolved, err := resolveExecutable(req.Argv[0], req.Dir, env)
	if err != nil {
		return execution{}, &StartError{Path: req.Argv[0], Err: err}
	}

	cmd := newCommand(resolved, req.Argv, env, req.Dir)
	cmd.WaitDelay = waitDelay
	if len(req.Stdin) > 0 {
		cmd.Stdin = bytes.NewReader(req.Stdin)
	}
	cmd.Stdout = stdoutW
	cmd.Stderr = stderrW

	started := time.Now()
	if err := cmd.Start(); err != nil {
		return execution{}, &StartError{Path: resolved, Err: err}
	}
	proc := cmd.Process
	done := make(chan struct{})

	var killOnce sync.Once
	terminate := func() {
		killOnce.Do(func() { terminateTree(proc, done) })
	}

	var verdictMu sync.Mutex
	verdict := verdictNone
	var verdictCause error
	setVerdict := func(kind int, cause error) {
		verdictMu.Lock()
		if verdict == verdictNone {
			verdict = kind
			verdictCause = cause
		}
		verdictMu.Unlock()
	}

	timer := time.AfterFunc(timeout, func() {
		setVerdict(verdictTimeout, nil)
		terminate()
	})
	stopWatches := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				setVerdict(verdictTimeout, ctx.Err())
			} else {
				setVerdict(verdictCanceled, ctx.Err())
			}
			terminate()
		case <-stopWatches:
		}
	}()
	if abort != nil {
		go func() {
			select {
			case <-abort:
				terminate()
			case <-stopWatches:
			}
		}()
	}

	waitErr := cmd.Wait()
	close(done)
	timer.Stop()
	close(stopWatches)

	verdictMu.Lock()
	kind, cause := verdict, verdictCause
	verdictMu.Unlock()

	return execution{
		timeout:      timeout,
		state:        cmd.ProcessState,
		waitErr:      waitErr,
		verdict:      kind,
		verdictCause: cause,
		duration:     time.Since(started),
	}, nil
}

func (l *Local) defaults(req Request) (timeout time.Duration, stdoutBudget, stderrBudget int64) {
	timeout = req.Timeout
	if timeout == 0 {
		timeout = l.defaultTimeout
	}
	stdoutBudget = req.StdoutBudget
	if stdoutBudget == 0 {
		stdoutBudget = l.defaultStdoutBudget
	}
	stderrBudget = req.StderrBudget
	if stderrBudget == 0 {
		stderrBudget = l.defaultStderrBudget
	}
	return timeout, stdoutBudget, stderrBudget
}

// execution is the raw outcome of a started process.
type execution struct {
	timeout      time.Duration
	state        *os.ProcessState
	waitErr      error
	verdict      int
	verdictCause error
	duration     time.Duration
}

func (e execution) exitCode() int {
	if e.state == nil {
		return -1
	}
	return e.state.ExitCode()
}

func (e execution) signal() os.Signal {
	return exitSignal(e.state)
}

func (e execution) verdictError() error {
	switch e.verdict {
	case verdictTimeout:
		return &TimeoutError{Timeout: e.timeout, Cause: e.verdictCause}
	case verdictCanceled:
		return &CanceledError{Cause: e.verdictCause}
	}
	return nil
}

// streamSink adapts a stream handler to an io.Writer.
type streamSink struct {
	mu      sync.Mutex
	handler func([]byte) error
	abort   func()
	err     error
}

func (s *streamSink) Write(p []byte) (int, error) {
	s.mu.Lock()
	if s.err != nil {
		err := s.err
		s.mu.Unlock()
		return 0, err
	}
	handler := s.handler
	s.mu.Unlock()

	if handler == nil {
		return len(p), nil
	}
	if err := invokeStreamHandler(handler, p); err != nil {
		s.mu.Lock()
		if s.err == nil {
			s.err = err
		}
		s.mu.Unlock()
		if s.abort != nil {
			s.abort()
		}
		return 0, err
	}
	return len(p), nil
}

func (s *streamSink) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

// invokeStreamHandler isolates a handler panic so a bad consumer can never take
// down the host process.
func invokeStreamHandler(handler func([]byte) error, p []byte) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = &InternalError{Err: fmt.Errorf("stream handler panic: %v", recovered)}
		}
	}()
	return handler(p)
}

// isExpectedWaitError reports wait results that still leave a usable exit
// status: the process exited non-zero, or a detached grandchild held its pipes
// past WaitDelay.
func isExpectedWaitError(err error) bool {
	var exitErr *exec.ExitError
	return errors.As(err, &exitErr) || errors.Is(err, exec.ErrWaitDelay)
}

// contextError classifies a context that was already done before start. A
// context deadline is a timeout; anything else is a cancellation.
func contextError(err error, timeout time.Duration) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return &TimeoutError{Timeout: timeout, Cause: err}
	}
	return &CanceledError{Cause: err}
}

// validateRequest checks everything that can be rejected before a process is
// started.
func validateRequest(ctx context.Context, req Request) error {
	if ctx == nil {
		return invalid("ctx", "must not be nil")
	}
	if req.Dir == "" {
		return invalid("Dir", "must not be empty")
	}
	if !filepath.IsAbs(req.Dir) {
		return invalid("Dir", "must be absolute")
	}
	if strings.IndexByte(req.Dir, 0) >= 0 {
		return invalid("Dir", "must not contain NUL")
	}
	if len(req.Argv) == 0 {
		return invalid("Argv", "must not be empty")
	}
	if req.Argv[0] == "" {
		return invalid("Argv[0]", "must not be empty")
	}
	for i, arg := range req.Argv {
		if strings.IndexByte(arg, 0) >= 0 {
			return invalid(fmt.Sprintf("Argv[%d]", i), "must not contain NUL")
		}
	}
	if req.Timeout < 0 {
		return invalid("Timeout", "must not be negative")
	}
	if req.StdoutBudget < 0 {
		return invalid("StdoutBudget", "must not be negative")
	}
	if req.StderrBudget < 0 {
		return invalid("StderrBudget", "must not be negative")
	}
	for key, value := range req.Env {
		if !validEnvKey(key) {
			return invalid(fmt.Sprintf("Env[%q]", key), "key must be non-empty and must not contain '=' or NUL")
		}
		if strings.IndexByte(value, 0) >= 0 {
			return invalid(fmt.Sprintf("Env[%q]", key), "value must not contain NUL")
		}
	}
	for i, name := range req.UnsetEnv {
		if !validEnvKey(name) {
			return invalid(fmt.Sprintf("UnsetEnv[%d]", i), "must be non-empty and must not contain '=' or NUL")
		}
	}
	return nil
}

func invalid(field, reason string) *InvalidRequestError {
	return &InvalidRequestError{Field: field, Reason: reason}
}
