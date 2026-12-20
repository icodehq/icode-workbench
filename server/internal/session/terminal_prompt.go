package session

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

const (
	terminalPromptClientID    = "icode-review-prompt"
	terminalPromptSubmitDelay = 120 * time.Millisecond
	maxTerminalPromptBytes    = 56 << 10
)

// TerminalPromptResult reports how far a terminal prompt delivery got.
type TerminalPromptResult struct {
	// Status is "sent", "partial", or "pasted".
	Status    string
	Pasted    bool
	Submitted bool
	Reason    string
}

// SendTerminalPrompt writes a review prompt into a live terminal agent. The
// host verifies the session is an idle agent, takes the PTY input lease
// without stealing it, pastes through bracketed paste, and submits with a
// separate Enter so a TUI cannot interpret newlines as early submissions.
func (s *Service) SendTerminalPrompt(ctx context.Context, sessionID, text string, submit bool) (TerminalPromptResult, error) {
	if ctx == nil {
		return TerminalPromptResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if sessionID == "" {
		return TerminalPromptResult{}, fmt.Errorf("%w: session ID is empty", ErrInvalidRequest)
	}
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return TerminalPromptResult{}, ErrSessionNotFound
		}
		return TerminalPromptResult{}, err
	}
	if normalizeChatKind(rec.Kind) != KindTerminal {
		return TerminalPromptResult{}, ErrNotTerminalSession
	}
	if rec.Harness == "" || rec.Harness == "shell" {
		return TerminalPromptResult{}, ErrNotAgentSession
	}
	if rec.State != StateLive {
		return TerminalPromptResult{}, ErrSessionNotLive
	}
	if err := s.checkTerminalPromptReady(sessionID); err != nil {
		return TerminalPromptResult{}, err
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.pty == nil || rt.incarnationID != rec.IncarnationID || rt.pty.State() != ptyx.StateRunning {
		return TerminalPromptResult{}, ErrTerminalUnavailable
	}
	prompt, err := sanitizeTerminalPrompt(text)
	if err != nil {
		return TerminalPromptResult{}, err
	}
	if err := rt.pty.AcquireInput(terminalPromptClientID); err != nil {
		return TerminalPromptResult{}, terminalPromptError(err)
	}
	defer rt.pty.ReleaseInput(terminalPromptClientID)

	if err := ctx.Err(); err != nil {
		return TerminalPromptResult{}, err
	}
	if _, err := rt.pty.Write(terminalPromptClientID, bracketedTerminalPaste(prompt)); err != nil {
		return TerminalPromptResult{}, terminalPromptError(err)
	}
	result := TerminalPromptResult{Pasted: true, Status: "partial"}
	if !submit {
		result.Status = "pasted"
		return result, nil
	}
	timer := time.NewTimer(terminalPromptSubmitDelay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		result.Reason = "canceled"
		return result, nil
	case <-timer.C:
	}
	if rt.pty.State() != ptyx.StateRunning {
		result.Reason = "terminal_unavailable"
		return result, nil
	}
	if err := s.checkTerminalPromptReady(sessionID); err != nil {
		result.Reason = terminalPromptReason(err)
		return result, nil
	}
	if _, err := rt.pty.Write(terminalPromptClientID, []byte("\r")); err != nil {
		result.Reason = "submit_failed"
		return result, nil
	}
	result.Submitted = true
	result.Status = "sent"
	return result, nil
}

func (s *Service) terminalPromptActivityState(sessionID string) activity.State {
	if s.activity == nil {
		return activity.StateUnknown
	}
	return s.activity.Get(sessionID).State
}

func (s *Service) checkTerminalPromptReady(sessionID string) error {
	switch s.terminalPromptActivityState(sessionID) {
	case activity.StateWaiting:
		return ErrAgentNeedsInput
	case activity.StateWorking:
		return ErrAgentNotReady
	default:
		return nil
	}
}

func terminalPromptReason(err error) string {
	switch {
	case errors.Is(err, ErrAgentNeedsInput):
		return "agent_needs_input"
	case errors.Is(err, ErrAgentNotReady):
		return "agent_not_ready"
	default:
		return "not_ready"
	}
}

func terminalPromptError(err error) error {
	switch {
	case errors.Is(err, ptyx.ErrInputLeaseHeld):
		return err
	case errors.Is(err, ptyx.ErrSessionExited), errors.Is(err, ptyx.ErrSessionClosed):
		return ErrTerminalUnavailable
	default:
		return fmt.Errorf("%w: %v", ErrTerminalUnavailable, err)
	}
}

// sanitizeTerminalPrompt keeps ordinary prompt text and newlines while
// stripping control characters that could terminate a bracketed paste or drive
// the terminal directly.
func sanitizeTerminalPrompt(text string) (string, error) {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	text = strings.TrimSpace(text)
	if text == "" {
		return "", fmt.Errorf("%w: prompt text is empty", ErrInvalidRequest)
	}
	var out strings.Builder
	out.Grow(len(text))
	for _, r := range text {
		switch {
		case r == '\n' || r == '\t':
			out.WriteRune(r)
		case r < 0x20 || r == 0x7f:
			// Drop ESC and other controls, including bracketed-paste markers.
		default:
			out.WriteRune(r)
		}
	}
	clean := out.String()
	if clean == "" {
		return "", fmt.Errorf("%w: prompt text is empty", ErrInvalidRequest)
	}
	if len(clean) > maxTerminalPromptBytes {
		return "", fmt.Errorf("%w: prompt is too large", ErrInvalidRequest)
	}
	return clean, nil
}

func bracketedTerminalPaste(prompt string) []byte {
	out := make([]byte, 0, len(prompt)+12)
	out = append(out, 0x1b, '[', '2', '0', '0', '~')
	out = append(out, prompt...)
	out = append(out, 0x1b, '[', '2', '0', '1', '~')
	return out
}
