package ptyx

import (
	"io"
	"sync"
)

// fakeProcess is an in-memory Process for session and manager tests. Output is
// written through a pipe so the session reader observes real streaming
// behavior; exit and close are explicit.
type fakeProcess struct {
	outputR *io.PipeReader
	outputW *io.PipeWriter

	done   chan struct{}
	writes chan []byte

	finishOnce sync.Once
	mu         sync.Mutex
	status     ExitStatus
	cols       uint16
	rows       uint16
	closes     int
}

func newFakeProcess() *fakeProcess {
	r, w := io.Pipe()
	return &fakeProcess{
		outputR: r,
		outputW: w,
		done:    make(chan struct{}),
		writes:  make(chan []byte, 64),
	}
}

func (f *fakeProcess) Read(p []byte) (int, error) { return f.outputR.Read(p) }

func (f *fakeProcess) Write(p []byte) (int, error) {
	select {
	case <-f.done:
		return 0, ErrSessionExited
	default:
	}
	copied := append([]byte(nil), p...)
	select {
	case f.writes <- copied:
		return len(p), nil
	case <-f.done:
		return 0, ErrSessionExited
	}
}

func (f *fakeProcess) Resize(cols, rows uint16) error {
	select {
	case <-f.done:
		return ErrSessionExited
	default:
	}
	f.mu.Lock()
	f.cols, f.rows = cols, rows
	f.mu.Unlock()
	return nil
}

func (f *fakeProcess) Close() error {
	f.mu.Lock()
	f.closes++
	f.mu.Unlock()
	f.finish(ExitStatus{Code: -1}, true)
	return nil
}

func (f *fakeProcess) Done() <-chan struct{} { return f.done }

func (f *fakeProcess) ExitStatus() ExitStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status
}

func (f *fakeProcess) PID() int { return 4242 }

// emit writes output that the session reads as terminal data.
func (f *fakeProcess) emit(s string) {
	_, _ = io.WriteString(f.outputW, s)
}

// exit simulates a natural process exit.
func (f *fakeProcess) exit(code int) {
	f.finish(ExitStatus{Code: code}, false)
}

// fail makes Read return err without ending the process, simulating a broken
// PTY while the child is still alive.
func (f *fakeProcess) fail(err error) {
	_ = f.outputW.CloseWithError(err)
}

func (f *fakeProcess) finish(status ExitStatus, requested bool) {
	f.finishOnce.Do(func() {
		status.Requested = requested
		f.mu.Lock()
		f.status = status
		f.mu.Unlock()
		_ = f.outputW.Close()
		close(f.done)
	})
}

func (f *fakeProcess) size() (uint16, uint16) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.cols, f.rows
}

func (f *fakeProcess) closeCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.closes
}

type fakeSpawner struct {
	mu      sync.Mutex
	procs   []*fakeProcess
	configs []Config
	err     error
}

func (f *fakeSpawner) Start(cfg Config) (Process, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	proc := newFakeProcess()
	f.procs = append(f.procs, proc)
	f.configs = append(f.configs, cfg)
	return proc, nil
}

func (f *fakeSpawner) last() *fakeProcess {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.procs) == 0 {
		return nil
	}
	return f.procs[len(f.procs)-1]
}

func (f *fakeSpawner) started() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.procs)
}
