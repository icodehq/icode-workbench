package ptyx

import (
	"errors"
	"io"
	"os"
	"testing"
)

type stubTerminal struct {
	readErr       error
	writeErr      error
	resizeErr     error
	consoleCloses int
	closes        int
	cols          int
	rows          int
}

func (s *stubTerminal) Read([]byte) (int, error) { return 0, s.readErr }
func (s *stubTerminal) Write(p []byte) (int, error) {
	if s.writeErr != nil {
		return 0, s.writeErr
	}
	return len(p), nil
}

func (s *stubTerminal) Resize(cols, rows int) error {
	if s.resizeErr != nil {
		return s.resizeErr
	}
	s.cols, s.rows = cols, rows
	return nil
}

func (s *stubTerminal) CloseConsole() error {
	s.consoleCloses++
	return nil
}

func (s *stubTerminal) Close() error {
	s.closes++
	return nil
}

func TestProcessExitStatus(t *testing.T) {
	term := &stubTerminal{}
	p := newProcess(term, &os.Process{Pid: 1}, func() (ExitStatus, error) {
		return ExitStatus{Code: 7}, nil
	})
	<-p.Done()
	if status := p.ExitStatus(); status.Code != 7 {
		t.Fatalf("ExitStatus.Code = %d, want 7", status.Code)
	}
	if p.PID() != 1 {
		t.Fatalf("PID = %d, want 1", p.PID())
	}
}

func TestProcessCloseIsIdempotent(t *testing.T) {
	term := &stubTerminal{}
	p := newProcess(term, &os.Process{Pid: 1}, func() (ExitStatus, error) {
		return ExitStatus{Code: 0}, nil
	})
	<-p.Done()
	if err := p.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := p.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if term.consoleCloses != 1 || term.closes != 1 {
		t.Fatalf("close counts = console:%d io:%d, want 1/1", term.consoleCloses, term.closes)
	}
}

func TestProcessWriteAfterExit(t *testing.T) {
	term := &stubTerminal{}
	p := newProcess(term, &os.Process{Pid: 1}, func() (ExitStatus, error) {
		return ExitStatus{Code: 0}, nil
	})
	<-p.Done()
	if _, err := p.Write([]byte("x")); !errors.Is(err, ErrSessionExited) {
		t.Fatalf("Write err = %v, want ErrSessionExited", err)
	}
}

func TestProcessResize(t *testing.T) {
	term := &stubTerminal{}
	p := newProcess(term, &os.Process{Pid: 1}, func() (ExitStatus, error) {
		return ExitStatus{Code: 0}, nil
	})
	if err := p.Resize(0, 24); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("Resize(0,24) = %v, want ErrInvalidConfig", err)
	}
	<-p.Done()
	if err := p.Resize(80, 24); !errors.Is(err, ErrSessionExited) {
		t.Fatalf("Resize after exit = %v, want ErrSessionExited", err)
	}
}

func TestProcessReadNormalizesEOF(t *testing.T) {
	term := &stubTerminal{readErr: io.EOF}
	p := newProcess(term, &os.Process{Pid: 1}, func() (ExitStatus, error) {
		return ExitStatus{}, nil
	})
	if _, err := p.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("Read err = %v, want io.EOF", err)
	}
	<-p.Done()
}

func TestProcessReadNormalizesClosedTerminal(t *testing.T) {
	term := &stubTerminal{readErr: os.ErrClosed}
	p := newProcess(term, &os.Process{Pid: 1}, func() (ExitStatus, error) {
		return ExitStatus{}, nil
	})
	if _, err := p.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("Read err = %v, want io.EOF", err)
	}
	<-p.Done()
}
