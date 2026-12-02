package execx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
	started := time.Now()
	if err := validateRequest(ctx, req); err != nil {
		return Result{}, err
	}

	timeout := req.Timeout
	if timeout == 0 {
		timeout = l.defaultTimeout
	}
	stdoutBudget := req.StdoutBudget
	if stdoutBudget == 0 {
		stdoutBudget = l.defaultStdoutBudget
	}
	stderrBudget := req.StderrBudget
	if stderrBudget == 0 {
		stderrBudget = l.defaultStderrBudget
	}

	if err := ctx.Err(); err != nil {
		return Result{}, contextError(err, timeout)
	}

	base := l.baseEnv
	if base == nil {
		base = os.Environ()
	}
	env := MergeEnv(base, req.Env)

	resolved, err := resolveExecutable(req.Argv[0], req.Dir, env)
	if err != nil {
		return Result{}, &StartError{Path: req.Argv[0], Err: err}
	}

	cmd := newCommand(resolved, req.Argv, env, req.Dir)
	cmd.WaitDelay = waitDelay
	if len(req.Stdin) > 0 {
		cmd.Stdin = bytes.NewReader(req.Stdin)
	}

	overflowCh := make(chan struct{})
	var overflowOnce sync.Once
	stdout := newStdoutCapture(stdoutBudget, func() {
		overflowOnce.Do(func() { close(overflowCh) })
	})
	stderr := newTailCapture(stderrBudget)
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	if err := cmd.Start(); err != nil {
		return Result{}, &StartError{Path: resolved, Err: err}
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
	go func() {
		select {
		case <-overflowCh:
			terminate()
		case <-stopWatches:
		}
	}()

	waitErr := cmd.Wait()
	close(done)
	timer.Stop()
	close(stopWatches)

	res := resultOf(stdout, stderr, cmd.ProcessState, time.Since(started))

	verdictMu.Lock()
	kind, cause := verdict, verdictCause
	verdictMu.Unlock()
	switch kind {
	case verdictTimeout:
		return res, &TimeoutError{Timeout: timeout, Cause: cause}
	case verdictCanceled:
		return res, &CanceledError{Cause: cause}
	}
	if waitErr != nil && !isExpectedWaitError(waitErr) {
		return res, &InternalError{Err: waitErr}
	}
	return res, nil
}

// resultOf assembles the Result from the captured output and process state.
func resultOf(stdout *stdoutCapture, stderr *tailCapture, state *os.ProcessState, duration time.Duration) Result {
	res := Result{
		Stdout:     stdout.String(),
		StderrTail: stderr.Tail(),
		ExitCode:   -1,
		Duration:   duration,
	}
	if state != nil {
		res.ExitCode = state.ExitCode()
		res.Signal = exitSignal(state)
	}
	if stdout.Truncated() {
		res.Truncated = true
		res.TruncationReason = TruncationStdout
	}
	return res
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
	return nil
}

func invalid(field, reason string) *InvalidRequestError {
	return &InvalidRequestError{Field: field, Reason: reason}
}
