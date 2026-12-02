package gitx

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// command is the execution contract for one Git invocation.
type command struct {
	op             string
	class          Class
	args           []string // full argv after the binary (globals included)
	timeout        time.Duration
	accepts        func(exitCode int) bool
	allowTruncated bool
	stdin          []byte
	stdoutBudget   int64
	stderrBudget   int64
	env            map[string]string
}

var indexLockBackoffs = []time.Duration{50 * time.Millisecond, 100 * time.Millisecond}

func (e *Engine) cmd(class Class, op string, args ...string) command {
	full := make([]string, 0, len(args)+4)
	full = append(full, "-c", "core.quotepath=false", "-c", "color.ui=false")
	full = append(full, args...)
	return command{op: op, class: class, args: full}
}

// withLongPaths prepends core.longpaths for local-Windows registry/clone ops.
func (e *Engine) withLongPaths(cmd command) command {
	if e.opts.Platform == "windows" {
		cmd.args = append([]string{"-c", "core.longpaths=true"}, cmd.args...)
	}
	return cmd
}

func (e *Engine) timeoutFor(class Class) time.Duration {
	switch class {
	case ClassObserve:
		return e.opts.ReadTimeout
	case ClassNetwork:
		return e.opts.NetworkTimeout
	default:
		return e.opts.MutateTimeout
	}
}

func (e *Engine) execRequest(dir string, cmd command) execx.Request {
	return execx.Request{
		Dir:          dir,
		Argv:         append([]string{e.gitPath}, cmd.args...),
		Env:          e.requestEnv(cmd.class, cmd.env),
		UnsetEnv:     gitIsolationEnv,
		Stdin:        cmd.stdin,
		Timeout:      cmd.timeout,
		StdoutBudget: cmd.stdoutBudget,
		StderrBudget: cmd.stderrBudget,
	}
}

func (e *Engine) prepare(cmd command) command {
	if cmd.timeout == 0 {
		cmd.timeout = e.timeoutFor(cmd.class)
	}
	return cmd
}

// run executes a capture command, retries index.lock contention for mutations,
// and classifies the result.
func (e *Engine) run(ctx context.Context, dir string, cmd command) (execx.Result, error) {
	if err := e.ensureVersion(ctx); err != nil {
		return execx.Result{}, err
	}
	cmd = e.prepare(cmd)
	req := e.execRequest(dir, cmd)

	attempts := 1
	if cmd.class != ClassObserve {
		attempts = len(indexLockBackoffs) + 1
	}
	var res execx.Result
	var err error
	for attempt := 0; attempt < attempts; attempt++ {
		res, err = e.runner.Run(ctx, req)
		if err != nil {
			return res, e.mapExecError(cmd, err)
		}
		if res.ExitCode != 0 && attempt+1 < attempts && isIndexLocked(res.StderrTail) {
			if !sleepContext(ctx, indexLockBackoffs[attempt]) {
				return res, ctx.Err()
			}
			continue
		}
		break
	}

	if res.Truncated && !cmd.allowTruncated {
		return res, &CommandError{
			Class:    cmd.class,
			Op:       cmd.op,
			ExitCode: res.ExitCode,
			Stderr:   boundedDetail(res.StderrTail, 2048),
			Err:      ErrOutputTruncated,
		}
	}
	if res.ExitCode == 0 {
		return res, nil
	}
	if cmd.accepts != nil && cmd.accepts(res.ExitCode) {
		return res, nil
	}
	cmdErr := commandErrorFor(cmd, res)
	if cmd.class != ClassObserve && isIndexLocked(res.StderrTail) {
		return res, withSentinel(ErrIndexLocked, cmdErr)
	}
	return res, cmdErr
}

// runStream executes a streaming command and classifies the result.
func (e *Engine) runStream(ctx context.Context, dir string, cmd command, handlers execx.StreamHandlers) (execx.StreamResult, error) {
	if err := e.ensureVersion(ctx); err != nil {
		return execx.StreamResult{}, err
	}
	streamRunner, ok := e.runner.(execx.StreamRunner)
	if !ok {
		return execx.StreamResult{}, ErrStreamingUnsupported
	}
	cmd = e.prepare(cmd)
	res, err := streamRunner.RunStream(ctx, e.execRequest(dir, cmd), handlers)
	if err != nil {
		return res, e.mapExecError(cmd, err)
	}
	if res.ExitCode == 0 {
		return res, nil
	}
	if cmd.accepts != nil && cmd.accepts(res.ExitCode) {
		return res, nil
	}
	return res, &CommandError{
		Class:    cmd.class,
		Op:       cmd.op,
		ExitCode: res.ExitCode,
		Stderr:   boundedDetail(res.StderrTail, 2048),
	}
}

// runText runs a command that must exit 0 and returns trimmed stdout.
func (e *Engine) runText(ctx context.Context, dir string, cmd command) (string, error) {
	res, err := e.run(ctx, dir, cmd)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(res.Stdout), nil
}

func (e *Engine) mapExecError(cmd command, err error) error {
	if errors.Is(err, execx.ErrStart) {
		return withSentinel(ErrGitUnavailable, err)
	}
	switch cmd.class {
	case ClassMutate, ClassRef, ClassIntegration:
		if errors.Is(err, execx.ErrTimeout) || errors.Is(err, execx.ErrCanceled) {
			return withSentinel(ErrAmbiguousMutation, err)
		}
	}
	return err
}

// commandErrorFor builds a *CommandError from a non-zero, non-accepted result.
func commandErrorFor(cmd command, res execx.Result) error {
	return &CommandError{
		Class:    cmd.class,
		Op:       cmd.op,
		ExitCode: res.ExitCode,
		Stderr:   boundedDetail(res.StderrTail, 2048),
	}
}

func isIndexLocked(stderr string) bool {
	return strings.Contains(stderr, "index.lock")
}

func sleepContext(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-ctx.Done():
		return false
	}
}
