package session

import (
	"context"
	"errors"
	"sync"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

// OutputEvent is one terminal output chunk or lag notice.
type OutputEvent struct {
	Data         []byte
	Lagged       bool
	DroppedBytes int64
}

// Terminal is one client attachment to a session incarnation. It hides ptyx
// types and rejects stale incarnations.
type Terminal struct {
	service       *Service
	sessionID     string
	incarnationID string
	clientID      string

	pty        TerminalSession
	attachment *ptyx.Attachment
	events     chan OutputEvent
	stop       chan struct{}
	closeOnce  sync.Once
}

// Attach adds a client to the current session incarnation.
func (s *Service) Attach(ctx context.Context, id, clientID string) (*Terminal, error) {
	if ctx == nil {
		return nil, ErrInvalidRequest
	}
	if clientID == "" {
		return nil, ErrInvalidRequest
	}
	st, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	rec, err := st.Sessions().Get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return nil, ErrSessionNotFound
		}
		return nil, err
	}
	if rec.Kind == KindChat {
		return nil, ErrNotChatSession
	}
	switch {
	case rec.State == StateStarting:
		return nil, ErrSessionStarting
	case rec.State == StateUnavailable:
		return nil, ErrTerminalUnavailable
	}
	rt := s.runtimeFor(id)
	var ptySession TerminalSession
	if rt != nil && rt.incarnationID == rec.IncarnationID {
		ptySession = rt.pty
	}
	if ptySession == nil && rec.IncarnationID != "" && s.pty != nil {
		if exited, ok := s.pty.Get(rec.IncarnationID); ok {
			ptySession = exited
		}
	}
	if ptySession == nil {
		return nil, ErrTerminalUnavailable
	}
	attachment, err := ptySession.Attach(clientID)
	if err != nil {
		return nil, err
	}
	t := &Terminal{
		service: s, sessionID: id, incarnationID: rec.IncarnationID,
		clientID: clientID, pty: ptySession, attachment: attachment,
		events: make(chan OutputEvent, 64), stop: make(chan struct{}),
	}
	go t.pump()
	return t, nil
}

func (t *Terminal) pump() {
	defer close(t.events)
	for {
		select {
		case <-t.stop:
			return
		case event, ok := <-t.attachment.Events:
			if !ok {
				return
			}
			out := OutputEvent{Data: event.Data, DroppedBytes: event.DroppedBytes}
			if event.Kind == ptyx.EventLagged {
				out.Lagged = true
			}
			select {
			case t.events <- out:
			case <-t.stop:
				return
			}
		}
	}
}

func (t *Terminal) SessionID() string { return t.sessionID }

func (t *Terminal) IncarnationID() string { return t.incarnationID }

func (t *Terminal) Snapshot() []byte {
	return append([]byte(nil), t.attachment.Snapshot...)
}

func (t *Terminal) Truncated() bool { return t.attachment.Truncated }

func (t *Terminal) DroppedBytes() int64 { return t.attachment.DroppedBytes }

func (t *Terminal) Size() (uint16, uint16) { return t.pty.Size() }

func (t *Terminal) Events() <-chan OutputEvent { return t.events }

func (t *Terminal) Done() <-chan struct{} { return t.attachment.Done }

// ExitStatus reports the process exit status when the incarnation has exited.
func (t *Terminal) ExitStatus() (code int, requested bool, ok bool) {
	if t.pty == nil {
		return 0, false, false
	}
	status, ok := t.pty.ExitStatus()
	return status.Code, status.Requested, ok
}

func (t *Terminal) AcquireInput() error {
	if err := t.gate(); err != nil {
		return err
	}
	return t.pty.AcquireInput(t.clientID)
}

func (t *Terminal) TakeoverInput() error {
	if err := t.gate(); err != nil {
		return err
	}
	return t.pty.TakeoverInput(t.clientID)
}

func (t *Terminal) ReleaseInput() {
	t.pty.ReleaseInput(t.clientID)
}

func (t *Terminal) Write(p []byte) (int, error) {
	if err := t.gate(); err != nil {
		return 0, err
	}
	return t.pty.Write(t.clientID, p)
}

func (t *Terminal) Resize(cols, rows uint16) error {
	if err := t.gate(); err != nil {
		return err
	}
	return t.pty.Resize(cols, rows)
}

// Close detaches this client. It is idempotent.
func (t *Terminal) Close() error {
	t.closeOnce.Do(func() {
		close(t.stop)
		if t.attachment != nil && t.attachment.Detach != nil {
			t.attachment.Detach()
		}
	})
	return nil
}

func (t *Terminal) gate() error {
	st, err := t.service.mustStore()
	if err != nil {
		return err
	}
	rec, err := st.Sessions().Get(context.Background(), t.sessionID)
	if err != nil {
		return err
	}
	if rec.IncarnationID != t.incarnationID {
		return ErrStaleIncarnation
	}
	if rec.State != StateLive {
		return ErrSessionNotLive
	}
	return nil
}
