package ptyx

import (
	"errors"
	"io"
	"os"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// killTimeout bounds how long Close waits for the child to be reaped after the
// termination signal. ptyx is the only owner of the PTY, so a bounded close is
// safer than blocking a client request forever.
const killTimeout = 5 * time.Second

// ExitStatus is the outcome of a PTY child. Signal is populated on Unix only;
// Windows reports the exit code. Requested is true when Close was called while
// the child was still live.
type ExitStatus struct {
	Code      int
	Signal    os.Signal
	Requested bool
	Err       error
}

// Process is one command attached to a local pseudo-terminal. Reads and writes
// are single-reader/single-writer; the session owns the reader and serializes
// writers.
type Process interface {
	Read(p []byte) (int, error)
	Write(p []byte) (int, error)
	Resize(cols, rows uint16) error
	Close() error
	Done() <-chan struct{}
	ExitStatus() ExitStatus
	PID() int
}

// Spawner starts a Process. Manager takes one so tests can drive sessions
// without a real PTY.
type Spawner interface {
	Start(Config) (Process, error)
}

// SpawnerFunc adapts a function to Spawner.
type SpawnerFunc func(Config) (Process, error)

func (f SpawnerFunc) Start(cfg Config) (Process, error) { return f(cfg) }

// Start starts cfg attached to a new local PTY.
func Start(cfg Config) (Process, error) { return startLocal(cfg) }

// terminal is the platform-neutral view of the PTY that process needs.
// CloseConsole exists because ConPTY requires a separate console close before
// its output pipe reaches EOF; on Unix it is a no-op.
type terminal interface {
	io.ReadWriteCloser
	Resize(cols, rows int) error
	CloseConsole() error
}

// process is the platform-neutral Process implementation. It owns the waiter
// goroutine and the close lifecycle; the go-pty adapter only supplies terminal
// IO and the wait function.
type process struct {
	term  terminal
	proc  *os.Process
	guard processGuard
	wait  func() (ExitStatus, error)

	done chan struct{}

	mu             sync.Mutex
	status         ExitStatus
	closeRequested bool
	closeErr       error

	consoleOnce sync.Once
	consoleErr  error
	ioOnce      sync.Once
	ioErr       error

	closeOnce sync.Once
	closeDone chan struct{}
}

func newProcess(term terminal, proc *os.Process, wait func() (ExitStatus, error)) *process {
	p := &process{
		term:      term,
		proc:      proc,
		wait:      wait,
		done:      make(chan struct{}),
		closeDone: make(chan struct{}),
	}
	go p.reap()
	return p
}

// reap waits for the child and publishes the final status before closing Done.
// ExitStatus must only be consulted after Done is closed.
func (p *process) reap() {
	status, err := p.wait()
	if err != nil && status.Err == nil {
		status.Err = err
	}
	p.mu.Lock()
	if p.closeRequested {
		status.Requested = true
	}
	p.status = status
	p.mu.Unlock()
	close(p.done)
}

func (p *process) Read(buf []byte) (int, error) {
	n, err := p.term.Read(buf)
	if err != nil && (errors.Is(err, io.EOF) || isClosedReadError(err)) {
		return n, io.EOF
	}
	return n, err
}

func (p *process) Write(buf []byte) (int, error) {
	select {
	case <-p.done:
		return 0, ErrSessionExited
	default:
	}
	n, err := p.term.Write(buf)
	if err != nil {
		select {
		case <-p.done:
			return n, ErrSessionExited
		default:
		}
	}
	return n, err
}

func (p *process) Resize(cols, rows uint16) error {
	if err := validateDimensions(cols, rows); err != nil {
		return err
	}
	select {
	case <-p.done:
		return ErrSessionExited
	default:
	}
	if err := p.term.Resize(int(cols), int(rows)); err != nil {
		select {
		case <-p.done:
			return ErrSessionExited
		default:
		}
		return err
	}
	return nil
}

// Close is idempotent and bounded. The first call marks the exit as requested,
// terminates the process tree, closes the console (so a Windows reader reaches
// EOF), waits up to killTimeout for the child, and then closes the PTY IO.
// Concurrent callers share the same result.
func (p *process) Close() error {
	p.closeOnce.Do(func() {
		go func() {
			err := p.shutdown()
			p.mu.Lock()
			p.closeErr = err
			p.mu.Unlock()
			close(p.closeDone)
		}()
	})
	<-p.closeDone
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.closeErr
}

func (p *process) shutdown() error {
	select {
	case <-p.done:
	default:
		p.mu.Lock()
		p.closeRequested = true
		p.mu.Unlock()
		if p.guard != nil {
			p.guard.Kill()
		}
		execx.TerminateTree(p.proc, p.done)
	}
	_ = p.closeConsole()

	timedOut := false
	select {
	case <-p.done:
	case <-time.After(killTimeout):
		timedOut = true
	}
	_ = p.closeIO()
	if p.guard != nil {
		p.guard.Close()
	}
	if timedOut {
		return ErrKillTimeout
	}
	return nil
}

// closeConsole is the first, drain-safe half of the Windows teardown. It lets
// the output pipe reach EOF while the read end is still open. On Unix it is a
// no-op because closing the parent slave already provides EOF.
func (p *process) closeConsole() error {
	p.consoleOnce.Do(func() { p.consoleErr = p.term.CloseConsole() })
	return p.consoleErr
}

// closeIO releases the PTY file descriptors. It is safe to call more than once
// and safe to call after closeConsole.
func (p *process) closeIO() error {
	p.ioOnce.Do(func() { p.ioErr = p.term.Close() })
	return p.ioErr
}

func (p *process) Done() <-chan struct{} { return p.done }

func (p *process) ExitStatus() ExitStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.status
}

func (p *process) PID() int {
	if p.proc == nil {
		return 0
	}
	return p.proc.Pid
}
