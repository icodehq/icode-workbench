package session

import (
	"errors"
	"fmt"
)

var (
	ErrNotStarted           = errors.New("session: service is not started")
	ErrClosed               = errors.New("session: service is closed")
	ErrSessionNotFound      = errors.New("session: session not found")
	ErrLiveSession          = errors.New("session: session is live")
	ErrStopIncomplete       = errors.New("session: process may still be running")
	ErrNotResumable         = errors.New("session: session is not resumable")
	ErrNoResumeToken        = errors.New("session: no resume token")
	ErrResumeDataMissing    = errors.New("session: resume data is missing")
	ErrWorktreeInconsistent = errors.New("session: worktree is inconsistent")
	ErrWorktreeLocked       = errors.New("session: worktree is locked")
	ErrWorktreeRemove       = errors.New("session: worktree removal failed")
	ErrStaleIncarnation     = errors.New("session: stale incarnation")
	ErrSessionStarting      = errors.New("session: session is starting")
	ErrSessionNotLive       = errors.New("session: session is not live")
	ErrTerminalUnavailable  = errors.New("session: terminal is unavailable")
	ErrProviderUnavailable  = errors.New("session: provider is unavailable")
	ErrInvalidRequest       = errors.New("session: invalid request")
	ErrSchemaNewer          = errors.New("session: database schema is newer")
)

// LaunchError reports a failed session launch after a durable intent exists.
type LaunchError struct {
	SessionID string
	Stage     string
	Err       error
}

func (e *LaunchError) Error() string {
	if e == nil {
		return ""
	}
	if e.SessionID == "" {
		return fmt.Sprintf("session launch %s: %v", e.Stage, e.Err)
	}
	return fmt.Sprintf("session %s launch %s: %v", e.SessionID, e.Stage, e.Err)
}

func (e *LaunchError) Unwrap() error { return e.Err }
