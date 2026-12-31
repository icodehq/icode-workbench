package ptyx

import (
	"errors"
	"io"
	"sync"
	"time"
)

const (
	readChunkSize    = 32 << 10
	exitDrain        = 250 * time.Millisecond
	readCloseTimeout = 1 * time.Second
)

// Spec describes one session. ID is caller-chosen and must be unique in the
// manager; Argv/Dir/Env/Cols/Rows follow Config. ScrollbackBytes overrides the
// manager default for this session.
type Spec struct {
	ID              string
	Argv            []string
	Dir             string
	Env             []string
	Cols            uint16
	Rows            uint16
	ScrollbackBytes int
	// Observer, when set, sees every raw read chunk before it is written to the
	// ring or fanned out to attachments. The chunk is read-only and valid only
	// for the call. Returned replies are written to the PTY input side without
	// taking the human input lease; they are intended for small terminal control
	// replies such as an OSC capability probe.
	Observer OutputObserver
}

// OutputObserver observes raw PTY output and may return control replies.
//
// The chunk must not be retained or mutated. Replies are serialized with client
// writes but do not require AcquireInput. Observers run on the PTY reader
// goroutine and must not block; a panic is recovered and treated as no replies.
type OutputObserver interface {
	Observe(chunk []byte) [][]byte
}

// State is a session's lifecycle state.
type State uint8

const (
	// StateRunning means the child is alive (or its exit has not been
	// finalized yet).
	StateRunning State = iota
	// StateExited means the child is reaped and the session is retained for
	// replay until Remove or Close.
	StateExited
	// StateClosed means the session was closed and is no longer attachable.
	StateClosed
)

func (s State) String() string {
	switch s {
	case StateRunning:
		return "running"
	case StateExited:
		return "exited"
	case StateClosed:
		return "closed"
	default:
		return "unknown"
	}
}

// EventKind distinguishes output from a gap notice.
type EventKind uint8

const (
	// EventData carries PTY bytes.
	EventData EventKind = iota
	// EventLagged announces bytes that were dropped before the next event.
	EventLagged
)

// Event is one delivery to an attachment. Data is shared and read-only; a
// client must not mutate it. DroppedBytes is set on EventLagged.
type Event struct {
	Kind         EventKind
	Data         []byte
	DroppedBytes int64
}

// Attachment is one client's view of a session. Events delivers output after
// the snapshot; it closes after all data and after the session exits. Done
// closes when the session exits; ExitStatus is final once it does. Detach is
// idempotent and releases the subscription and any input lease held by this
// client.
type Attachment struct {
	Snapshot     []byte
	Truncated    bool
	DroppedBytes int64
	Cols         uint16
	Rows         uint16
	Events       <-chan Event
	Done         <-chan struct{}
	Detach       func()
}

// SessionInfo is a point-in-time summary for Manager.List.
type SessionInfo struct {
	ID         string
	State      State
	ExitStatus ExitStatus
	Cols       uint16
	Rows       uint16
	Clients    int
	PID        int
}

// drainable is implemented by the platform process. It lets the session close
// the Windows console to produce EOF, drain, and only then close the PTY.
type drainable interface {
	closeConsole() error
	closeIO() error
}

// Session is a PTY child plus its scrollback and subscribers. It is safe for
// concurrent use. The manager owns its lifetime; clients attach and detach.
type Session struct {
	id       string
	pid      int
	proc     Process
	drain    drainable
	observer OutputObserver

	ring  *scrollback
	queue int

	mu         sync.Mutex
	state      State
	status     ExitStatus
	statusOK   bool
	subs       map[*subscriber]struct{}
	inputOwner string
	cols       uint16
	rows       uint16
	readErr    error
	closing    bool

	done       chan struct{}
	readerDone chan struct{}
	finishOnce sync.Once

	closeOnce sync.Once
	closeDone chan struct{}
	closeErr  error

	terminateOnce sync.Once
	terminateDone chan struct{}
	terminateErr  error

	writeMu sync.Mutex
}

func newSession(id string, proc Process, cols, rows uint16, scrollbackBytes, queue int, observer OutputObserver) *Session {
	s := &Session{
		id:         id,
		pid:        proc.PID(),
		proc:       proc,
		observer:   observer,
		ring:       newScrollback(scrollbackBytes),
		queue:      queue,
		state:      StateRunning,
		subs:       make(map[*subscriber]struct{}),
		cols:       cols,
		rows:       rows,
		done:       make(chan struct{}),
		readerDone: make(chan struct{}),
		closeDone:  make(chan struct{}),

		terminateDone: make(chan struct{}),
	}
	s.drain, _ = proc.(drainable)
	go s.readLoop()
	go s.monitor()
	return s
}

func (s *Session) ID() string { return s.id }

// PID returns the child process id.
func (s *Session) PID() int { return s.pid }

func (s *Session) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}

func (s *Session) Done() <-chan struct{} { return s.done }

func (s *Session) ExitStatus() (ExitStatus, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.status, s.statusOK
}

// ProcessExited reports whether the child process has itself exited and its
// exit status is final. Unlike Done and ExitStatus it does not wait for the
// asynchronous monitor to drain the reader and finalize the session: the
// process status is published before the process Done channel closes, so a
// true result is authoritative even while Done is still open.
func (s *Session) ProcessExited() (ExitStatus, bool) {
	select {
	case <-s.proc.Done():
		return s.proc.ExitStatus(), true
	default:
		return ExitStatus{}, false
	}
}

func (s *Session) Size() (cols, rows uint16) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cols, s.rows
}

// Attach returns a snapshot and a live subscription under one lock, so no
// output is lost or duplicated between them. An exited session returns a
// snapshot with closed Events and an already-closed Done.
func (s *Session) Attach(clientID string) (*Attachment, error) {
	if clientID == "" {
		return nil, invalidConfig("clientID", "must not be empty")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	switch s.state {
	case StateClosed:
		return nil, ErrSessionClosed
	case StateExited:
		snapshot, dropped := s.ring.snapshot()
		events := make(chan Event)
		close(events)
		return &Attachment{
			Snapshot:     snapshot,
			Truncated:    dropped > 0,
			DroppedBytes: dropped,
			Cols:         s.cols,
			Rows:         s.rows,
			Events:       events,
			Done:         s.done,
			Detach:       func() {},
		}, nil
	}

	sub := newSubscriber(s.queue, clientID)
	s.subs[sub] = struct{}{}
	snapshot, dropped := s.ring.snapshot()
	var once sync.Once
	return &Attachment{
		Snapshot:     snapshot,
		Truncated:    dropped > 0,
		DroppedBytes: dropped,
		Cols:         s.cols,
		Rows:         s.rows,
		Events:       sub.events,
		Done:         s.done,
		Detach:       func() { once.Do(func() { s.detach(sub) }) },
	}, nil
}

func (s *Session) detach(sub *subscriber) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sub.closed {
		return
	}
	sub.closeLocked()
	delete(s.subs, sub)
	if s.inputOwner == sub.clientID {
		s.inputOwner = ""
	}
}

// AcquireInput grants the input lease unless another client holds it. It is
// idempotent for the current owner.
func (s *Session) AcquireInput(clientID string) error {
	if clientID == "" {
		return invalidConfig("clientID", "must not be empty")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.inputStateLocked(); err != nil {
		return err
	}
	if s.inputOwner == "" || s.inputOwner == clientID {
		s.inputOwner = clientID
		return nil
	}
	return ErrInputLeaseHeld
}

// TakeoverInput forcibly reassigns the input lease, for reconnects. An
// in-flight Write from the previous owner completes before the switch.
func (s *Session) TakeoverInput(clientID string) error {
	if clientID == "" {
		return invalidConfig("clientID", "must not be empty")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.inputStateLocked(); err != nil {
		return err
	}
	s.inputOwner = clientID
	return nil
}

// ReleaseInput clears the lease when held by clientID.
func (s *Session) ReleaseInput(clientID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inputOwner == clientID {
		s.inputOwner = ""
	}
}

// Write sends input to the PTY. Only the input lease owner may write. The
// session lock is released before the PTY write so a slow writer cannot stall
// ingest, attach, or exit.
func (s *Session) Write(clientID string, p []byte) (int, error) {
	if clientID == "" {
		return 0, invalidConfig("clientID", "must not be empty")
	}
	if len(p) == 0 {
		return 0, nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	s.mu.Lock()
	if err := s.inputStateLocked(); err != nil {
		s.mu.Unlock()
		return 0, err
	}
	if s.inputOwner != clientID {
		s.mu.Unlock()
		return 0, ErrInputLeaseHeld
	}
	s.mu.Unlock()

	n, err := s.proc.Write(p)
	if err != nil {
		s.mu.Lock()
		state := s.state
		s.mu.Unlock()
		switch state {
		case StateClosed:
			return n, ErrSessionClosed
		case StateExited:
			return n, ErrSessionExited
		}
	}
	return n, err
}

// Resize applies the last successful size. Unlike Write it is not gated by the
// input lease: a client that is allowed to view may also fit the view.
func (s *Session) Resize(cols, rows uint16) error {
	if err := validateDimensions(cols, rows); err != nil {
		return err
	}
	s.mu.Lock()
	if err := s.inputStateLocked(); err != nil {
		s.mu.Unlock()
		return err
	}
	s.mu.Unlock()

	if err := s.proc.Resize(cols, rows); err != nil {
		s.mu.Lock()
		state := s.state
		s.mu.Unlock()
		switch state {
		case StateClosed:
			return ErrSessionClosed
		case StateExited:
			return ErrSessionExited
		}
		return err
	}
	s.mu.Lock()
	s.cols, s.rows = cols, rows
	s.mu.Unlock()
	return nil
}

// Terminate kills the child if it is still live, waits for it to be reaped, and
// leaves the session in StateExited. Scrollback and attachments remain
// available; a subsequent Close marks the session closed. It is idempotent.
func (s *Session) Terminate() error {
	s.terminateOnce.Do(func() {
		s.terminateErr = s.doTerminate()
		close(s.terminateDone)
	})
	<-s.terminateDone
	return s.terminateErr
}

func (s *Session) doTerminate() error {
	s.mu.Lock()
	if s.state == StateClosed || s.state == StateExited {
		s.mu.Unlock()
		return nil
	}
	s.closing = true
	s.mu.Unlock()

	err := s.proc.Close()
	if errors.Is(err, ErrKillTimeout) {
		s.finish(ExitStatus{Code: -1, Requested: true, Err: err})
		return err
	}
	select {
	case <-s.done:
	case <-time.After(killTimeout):
		err = errors.Join(err, ErrKillTimeout)
		s.finish(ExitStatus{Code: -1, Requested: true, Err: ErrKillTimeout})
	}
	return err
}

// Close kills the child if it is still live, waits for it to be reaped, and
// marks the session closed. It is idempotent. Use Terminate to stop the child
// while retaining the exited session for snapshot attachment.
func (s *Session) Close() error {
	s.closeOnce.Do(func() {
		s.closeErr = s.doClose()
		close(s.closeDone)
	})
	<-s.closeDone
	return s.closeErr
}

func (s *Session) doClose() error {
	err := s.Terminate()
	s.mu.Lock()
	if s.state == StateExited {
		s.state = StateClosed
	}
	for sub := range s.subs {
		sub.closeLocked()
		delete(s.subs, sub)
	}
	s.inputOwner = ""
	s.mu.Unlock()
	return err
}

func (s *Session) readLoop() {
	defer close(s.readerDone)
	buf := make([]byte, readChunkSize)
	for {
		n, err := s.proc.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if replies := s.observe(chunk); len(replies) > 0 {
				s.writeControl(replies)
			}
			s.publish(chunk)
		}
		if err == nil {
			continue
		}
		if errors.Is(err, io.EOF) {
			return
		}

		s.mu.Lock()
		live := !s.closing && s.state == StateRunning
		if live && s.readErr == nil {
			s.readErr = err
		}
		s.mu.Unlock()
		if live {
			// A PTY that fails while the child is alive leaves the session
			// unusable; stop the tree so the monitor can finalize it.
			_ = s.proc.Close()
		}
		return
	}
}

// monitor finalizes an exit only after the reader has had a chance to drain
// the last bytes. On Windows the console close is what makes Read return EOF;
// on Unix the slave close already did. Bounds keep a stuck descriptor from
// retaining the session forever.
func (s *Session) monitor() {
	<-s.proc.Done()
	// From here on a read error is teardown, not a live-process failure.
	s.mu.Lock()
	s.closing = true
	s.mu.Unlock()

	select {
	case <-s.readerDone:
	case <-time.After(exitDrain):
		if s.drain != nil {
			_ = s.drain.closeConsole()
		}
		select {
		case <-s.readerDone:
		case <-time.After(readCloseTimeout):
			if s.drain != nil {
				_ = s.drain.closeIO()
			}
			select {
			case <-s.readerDone:
			case <-time.After(readCloseTimeout):
			}
		}
	}
	if s.drain != nil {
		_ = s.drain.closeIO()
	}
	s.finish(s.proc.ExitStatus())
}

// observe runs the optional observer, recovering a panic so a broken observer
// cannot take down the reader.
func (s *Session) observe(chunk []byte) (replies [][]byte) {
	if s.observer == nil {
		return nil
	}
	defer func() {
		if recover() != nil {
			replies = nil
		}
	}()
	return s.observer.Observe(chunk)
}

// writeControl writes observer replies without requiring the input lease. It
// takes writeMu first, matching Write's lock order, and never holds mu while
// writing to the process.
func (s *Session) writeControl(replies [][]byte) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.mu.Lock()
	running := s.state == StateRunning
	s.mu.Unlock()
	if !running {
		return
	}
	for _, reply := range replies {
		if len(reply) == 0 {
			continue
		}
		if _, err := s.proc.Write(reply); err != nil {
			return
		}
	}
}

func (s *Session) publish(p []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state != StateRunning {
		return
	}
	s.ring.write(p)
	if len(s.subs) == 0 {
		return
	}
	// One copy per read chunk, shared by every subscriber. Event.Data is
	// documented read-only, so sharing is safe.
	data := append([]byte(nil), p...)
	for sub := range s.subs {
		sub.publish(data)
	}
}

// finish publishes the final status and closes every subscriber. The status is
// stored before any channel closes, so ExitStatus is valid once Done or Events
// reports closure.
func (s *Session) finish(status ExitStatus) {
	s.finishOnce.Do(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.readErr != nil && status.Err == nil {
			status.Err = s.readErr
		}
		if s.state == StateRunning {
			s.state = StateExited
		}
		s.status = status
		s.statusOK = true
		for sub := range s.subs {
			sub.closeLocked()
			delete(s.subs, sub)
		}
		s.inputOwner = ""
		close(s.done)
	})
}

func (s *Session) inputStateLocked() error {
	switch s.state {
	case StateClosed:
		return ErrSessionClosed
	case StateExited:
		return ErrSessionExited
	default:
		return nil
	}
}

func (s *Session) info() SessionInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	return SessionInfo{
		ID:         s.id,
		State:      s.state,
		ExitStatus: s.status,
		Cols:       s.cols,
		Rows:       s.rows,
		Clients:    len(s.subs),
		PID:        s.pid,
	}
}
