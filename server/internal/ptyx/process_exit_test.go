package ptyx

import (
	"io"
	"sync"
	"testing"
	"time"
)

// stalledReadProcess exits its child while Read stays blocked, so the session
// monitor cannot finalize and Done stays open even though the process itself
// has already exited.
type stalledReadProcess struct {
	readGate chan struct{}

	done   chan struct{}
	once   sync.Once
	mu     sync.Mutex
	status ExitStatus
}

func newStalledReadProcess() *stalledReadProcess {
	return &stalledReadProcess{readGate: make(chan struct{}), done: make(chan struct{})}
}

func (p *stalledReadProcess) Read([]byte) (int, error) {
	<-p.readGate
	return 0, io.EOF
}

func (p *stalledReadProcess) Write([]byte) (int, error)   { return 0, ErrSessionExited }
func (p *stalledReadProcess) Resize(uint16, uint16) error { return nil }
func (p *stalledReadProcess) Close() error {
	p.exit(ExitStatus{Code: -1, Requested: true})
	return nil
}
func (p *stalledReadProcess) Done() <-chan struct{} { return p.done }
func (p *stalledReadProcess) ExitStatus() ExitStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.status
}
func (p *stalledReadProcess) PID() int { return 4242 }

func (p *stalledReadProcess) exit(status ExitStatus) {
	p.once.Do(func() {
		p.mu.Lock()
		p.status = status
		p.mu.Unlock()
		close(p.done)
	})
}

func TestSessionProcessExited(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})
	if status, ok := session.ProcessExited(); ok {
		t.Fatalf("ProcessExited while running = %+v, true; want false", status)
	}
	proc.exit(7)
	status, ok := session.ProcessExited()
	if !ok || status.Code != 7 || status.Requested {
		t.Fatalf("ProcessExited after exit = %+v, %v; want code 7", status, ok)
	}
	select {
	case <-session.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("Done did not close after exit")
	}
	final, ok := session.ExitStatus()
	if !ok || final.Code != 7 {
		t.Fatalf("ExitStatus after Done = %+v, %v; want code 7", final, ok)
	}
}

func TestSessionProcessExitedBeforeMonitorFinalizes(t *testing.T) {
	proc := newStalledReadProcess()
	manager := NewManager(ManagerOptions{
		Spawner: SpawnerFunc(func(Config) (Process, error) { return proc, nil }),
	})
	t.Cleanup(func() {
		close(proc.readGate)
		_ = manager.Close()
	})
	session, err := manager.Create(Spec{
		ID: "s1", Argv: []string{"helper"}, Dir: t.TempDir(), Env: []string{},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if status, ok := session.ProcessExited(); ok {
		t.Fatalf("ProcessExited while running = %+v, true; want false", status)
	}
	proc.exit(ExitStatus{Code: 7})
	status, ok := session.ProcessExited()
	if !ok || status.Code != 7 {
		t.Fatalf("ProcessExited = %+v, %v; want code 7", status, ok)
	}
	// The reader is still blocked, so the monitor has not drained and must
	// not have finalized the session yet.
	select {
	case <-session.Done():
		t.Fatal("Done closed while the reader was still blocked")
	default:
	}
	if status, ok := session.ExitStatus(); ok {
		t.Fatalf("session ExitStatus = %+v, true before Done closed; want false", status)
	}
}
