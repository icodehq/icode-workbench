package session

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/approval"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

// Get returns one session snapshot.
func (s *Service) Get(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	rec, err := s.get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	return s.snapshot(rec), nil
}

// List returns sessions, optionally filtered to one worktree.
func (s *Service) List(ctx context.Context, worktreeID string) ([]Snapshot, error) {
	if ctx == nil {
		return nil, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	store, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	var records []hostdata.Session
	if worktreeID == "" {
		records, err = store.Sessions().ListAll(ctx)
	} else {
		records, err = store.Sessions().ListByWorktree(ctx, worktreeID)
	}
	if err != nil {
		return nil, err
	}
	out := make([]Snapshot, 0, len(records))
	for _, rec := range records {
		if worktreeID == "" && rec.BotID != "" {
			continue
		}
		out = append(out, s.snapshot(rec))
	}
	return out, nil
}

// ListByBot returns a Bot's active (non-archived) chat sessions, Home first.
func (s *Service) ListByBot(ctx context.Context, botID string) ([]Snapshot, error) {
	return s.listByBot(ctx, botID, false)
}

// ListAllByBot returns every chat attached to a Bot, including archived rows.
func (s *Service) ListAllByBot(ctx context.Context, botID string) ([]Snapshot, error) {
	return s.listByBot(ctx, botID, true)
}

func (s *Service) listByBot(ctx context.Context, botID string, includeArchived bool) ([]Snapshot, error) {
	if ctx == nil {
		return nil, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	store, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	var records []hostdata.Session
	if includeArchived {
		records, err = store.Sessions().ListAllByBot(ctx, botID)
	} else {
		records, err = store.Sessions().ListByBot(ctx, botID)
	}
	if err != nil {
		return nil, err
	}
	out := make([]Snapshot, 0, len(records))
	for _, rec := range records {
		out = append(out, s.snapshot(rec))
	}
	return out, nil
}

// ClearUnread consumes a finished turn's unread marker. It reports whether a
// marker was actually cleared.
func (s *Service) ClearUnread(sessionID string) bool {
	if s.activity == nil {
		return false
	}
	return s.activity.ClearUnread(sessionID)
}

// Update changes a session's title.
func (s *Service) Update(ctx context.Context, id, title string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	title = strings.TrimSpace(title)
	if title == "" {
		return Snapshot{}, fmt.Errorf("%w: title is required", ErrInvalidRequest)
	}
	title = truncateTitle(title)
	store, err := s.mustStore()
	if err != nil {
		return Snapshot{}, err
	}
	if err := store.Sessions().UpdateTitle(ctx, id, title, s.now()); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	rec, err := store.Sessions().Get(ctx, id)
	if err != nil {
		return Snapshot{}, err
	}
	s.publishState(rec)
	return s.snapshot(rec), nil
}

// Stop terminates a live PTY while retaining its exited snapshot.
func (s *Service) Stop(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	rec, err := s.get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	if rec.State.Terminal() {
		if rt := s.runtimeFor(id); rt != nil && rt.pty != nil && rt.pty.State() == ptyx.StateRunning {
			return s.snapshot(rec), ErrStopIncomplete
		}
		return s.snapshot(rec), nil
	}
	if rec.State == StateStarting {
		return s.snapshot(rec), ErrSessionStarting
	}
	if rec.Kind == KindChat {
		rt := s.runtimeFor(id)
		if rt == nil || rt.chat == nil || rt.incarnationID != rec.IncarnationID {
			return s.snapshot(rec), ErrChatUnavailable
		}
		s.markStopRequested(id, rec.IncarnationID)
		s.closeRuntimeChat(ctx, rt, rt.chat)
		s.finishChatSession(id, rec.IncarnationID, hostdata.SessionStateExited, nil, true)
		updated, getErr := s.get(ctx, id)
		if getErr != nil {
			return Snapshot{}, getErr
		}
		return s.snapshot(updated), nil
	}
	rt := s.runtimeFor(id)
	if rt == nil || rt.incarnationID != rec.IncarnationID || rt.pty == nil {
		return s.snapshot(rec), ErrTerminalUnavailable
	}
	s.markStopRequested(id, rec.IncarnationID)
	termErr := rt.pty.Terminate()
	status, _ := rt.pty.ExitStatus()
	s.finalizeExit(id, rec.IncarnationID, status)
	store, storeErr := s.mustStore()
	if storeErr != nil {
		return Snapshot{}, storeErr
	}
	updated, getErr := store.Sessions().Get(ctx, id)
	if getErr != nil {
		return Snapshot{}, getErr
	}
	return s.snapshot(updated), termErr
}

// Resume relaunches a terminal session's harness conversation.
func (s *Service) Resume(ctx context.Context, id string) (LaunchResult, error) {
	return s.relaunch(ctx, id, true)
}

// Archive stops a live Bot chat (if needed) and hides its row without deleting
// the transcript. Restoring requires Unarchive.
func (s *Service) Archive(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	rec, err := s.get(ctx, id)
	if err != nil {
		lock.Unlock()
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	if rec.Archived {
		snap := s.snapshot(rec)
		lock.Unlock()
		return snap, nil
	}
	wasActive := rec.State.Active()
	if wasActive {
		if rec.State == StateStarting {
			snap := s.snapshot(rec)
			lock.Unlock()
			return snap, ErrSessionStarting
		}
		if rec.Kind != KindChat {
			snap := s.snapshot(rec)
			lock.Unlock()
			return snap, fmt.Errorf("%w: only chat sessions can be archived", ErrInvalidRequest)
		}
		rt := s.runtimeFor(id)
		if rt == nil || rt.chat == nil || rt.incarnationID != rec.IncarnationID {
			snap := s.snapshot(rec)
			lock.Unlock()
			return snap, ErrChatUnavailable
		}
		s.markStopRequested(id, rec.IncarnationID)
		s.closeRuntimeChat(ctx, rt, rt.chat)
		s.finishChatSession(id, rec.IncarnationID, hostdata.SessionStateExited, nil, true)
	}
	store, err := s.mustStore()
	if err != nil {
		lock.Unlock()
		return Snapshot{}, err
	}
	if err := store.Sessions().SetArchived(ctx, id, true, s.now()); err != nil {
		lock.Unlock()
		if wasActive {
			_, _ = s.Resume(context.Background(), id)
		}
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	updated, err := s.get(ctx, id)
	snapErr := err
	var snap Snapshot
	if snapErr == nil {
		snap = s.snapshot(updated)
	}
	lock.Unlock()
	if snapErr != nil {
		if errors.Is(snapErr, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, snapErr
	}
	if !wasActive {
		s.publishState(updated)
	}
	return snap, nil
}

// Unarchive restores an archived chat's active visibility.
func (s *Service) Unarchive(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	rec, err := s.get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	if !rec.Archived {
		return s.snapshot(rec), nil
	}
	store, err := s.mustStore()
	if err != nil {
		return Snapshot{}, err
	}
	if err := store.Sessions().SetArchived(ctx, id, false, s.now()); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	updated, err := s.get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	return s.snapshot(updated), nil
}

// Restart relaunches a terminal session with a fresh conversation.
func (s *Service) Restart(ctx context.Context, id string) (LaunchResult, error) {
	return s.relaunch(ctx, id, false)
}

// Acknowledge dismisses a session's terminal attention (failure or unexpected
// exit). Reading a live waiting or unread state is handled by ClearUnread.
func (s *Service) Acknowledge(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	store, err := s.mustStore()
	if err != nil {
		return Snapshot{}, err
	}
	if err := store.Sessions().SetAttentionAcked(ctx, id, s.now()); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	rec, err := store.Sessions().Get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Snapshot{}, ErrSessionNotFound
		}
		return Snapshot{}, err
	}
	s.publishState(rec)
	return s.snapshot(rec), nil
}

func (s *Service) relaunch(ctx context.Context, id string, resume bool) (LaunchResult, error) {
	if ctx == nil {
		return LaunchResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	rec, err := s.get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return LaunchResult{}, ErrSessionNotFound
		}
		return LaunchResult{}, err
	}
	if rec.State.Active() {
		return LaunchResult{}, ErrLiveSession
	}
	if rec.Kind == KindChat {
		return s.relaunchChat(ctx, rec, resume)
	}
	if rec.BotID != "" {
		return LaunchResult{}, fmt.Errorf("%w: bot sessions are chat only", ErrInvalidRequest)
	}
	if rt := s.runtimeFor(id); rt != nil && rt.pty != nil && rt.pty.State() == ptyx.StateRunning {
		return LaunchResult{}, ErrStopIncomplete
	}
	if rec.Harness == ShellHarness {
		return s.relaunchShell(ctx, rec, resume)
	}
	target, err := s.resolveWorktree(ctx, rec)
	if err != nil {
		return LaunchResult{}, err
	}
	def, detection, err := s.detect(ctx, rec.Harness)
	if err != nil {
		return LaunchResult{}, err
	}
	// Legacy sessions (and explicitly machine-backed sessions) have no stored
	// provider; they relaunch on the machine's own CLI configuration.
	var providerCfg provider.Config
	var providerPlan *provider.Plan
	if rec.ProviderID != "" {
		providerCfg, providerPlan, err = s.resolveProvider(ctx, rec.Harness, rec.ProviderID)
		if err != nil {
			return LaunchResult{}, err
		}
	}
	approvalMode := approval.Normalize(rec.ApprovalMode)
	if !approval.Valid(approvalMode) {
		return LaunchResult{}, fmt.Errorf("%w: unknown approval mode %q", ErrInvalidRequest, rec.ApprovalMode)
	}
	if approvalMode == approval.ModeUnattended && !approval.Supports(rec.Harness) {
		return LaunchResult{}, fmt.Errorf("%w: %s does not support starting without prompts", ErrInvalidRequest, rec.Harness)
	}
	rec.ApprovalMode = approvalMode
	if err := s.prepareTrust(ctx, rec.Harness, target.Path, approvalMode); err != nil {
		return LaunchResult{}, err
	}
	token := rec.ResumeToken
	var extra []string
	if resume {
		if def.SessionDirEnv != "" && !sessionDirHasFiles(s.agentSessionDir(rec)) {
			return LaunchResult{}, ErrResumeDataMissing
		}
		extra, err = resumeArgs(def, rec.ResumeToken)
		if err != nil {
			return LaunchResult{}, err
		}
	} else if def.AssignsResumeToken {
		token = s.opts.NewID("cnv_")
		if err := validateGeneratedID("cnv_", token); err != nil {
			return LaunchResult{}, err
		}
		extra, err = def.CreatePlan(token)
		if err != nil {
			return LaunchResult{}, err
		}
	} else {
		token = ""
	}
	incarnationID := s.opts.NewID("inc_")
	if err := validateGeneratedID("inc_", incarnationID); err != nil {
		return LaunchResult{}, err
	}
	oldIncarnation := rec.IncarnationID
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	ok, err := store.Sessions().MarkStarting(ctx, rec.ID, incarnationID, token, s.now())
	if err != nil {
		return LaunchResult{}, err
	}
	if !ok {
		return LaunchResult{}, ErrLiveSession
	}
	rec.State = StateStarting
	rec.IncarnationID = incarnationID
	rec.ResumeToken = token
	rec.ExitCode = nil
	rec.ExitRequested = false
	rec.Error = nil
	if rt := s.runtimeFor(id); rt != nil {
		s.closePrepared(rt)
		if rt.pty != nil && oldIncarnation != "" {
			s.removeTerminalProcess(ctx, id, oldIncarnation, rt)
		}
		s.clearRuntimeFor(id, rt.incarnationID)
	} else if oldIncarnation != "" {
		s.removeTerminalProcess(ctx, id, oldIncarnation, nil)
	}
	cols, rows := defaultDimensions(0, 0)
	return s.launch(ctx, rec, target.Path, def, detection, providerCfg, providerPlan, extra, cols, rows)
}

// resolveTarget resolves a session's workspace: a Bot workspace or a repo
// worktree, depending on which target the row carries.
func (s *Service) resolveTarget(ctx context.Context, rec hostdata.Session) (WorkspaceTarget, error) {
	if rec.BotID != "" {
		var target BotWorkspaceTarget
		var err error
		if rec.GroupID != "" {
			if s.opts.Groups == nil {
				return WorkspaceTarget{}, fmt.Errorf("%w: group workspace resolver is unavailable", ErrInvalidRequest)
			}
			target, err = s.opts.Groups.ResolveGroupWorkspace(ctx, rec.GroupID, rec.BotID, groupRoomNameFromTitle(rec.Title, rec.BotID))
		} else {
			if s.opts.Bots == nil {
				return WorkspaceTarget{}, fmt.Errorf("%w: bot workspace resolver is unavailable", ErrInvalidRequest)
			}
			target, err = s.opts.Bots.ResolveBotWorkspace(ctx, rec.BotID)
		}
		if err != nil {
			return WorkspaceTarget{}, err
		}
		if target.Path == "" || !filepath.IsAbs(target.Path) {
			return WorkspaceTarget{}, fmt.Errorf("%w: invalid bot workspace path", ErrInvalidRequest)
		}
		return WorkspaceTarget{ID: rec.BotID, Path: target.Path, Instructions: target.Instructions, ManageBots: target.ManageBots}, nil
	}
	target, err := s.resolveWorktree(ctx, rec)
	if err != nil {
		return WorkspaceTarget{}, err
	}
	return WorkspaceTarget{ID: target.ID, Path: target.Path}, nil
}

// WorkspaceTarget is the resolved cwd and Bot instructions for one session.
type WorkspaceTarget struct {
	ID           string
	Path         string
	Instructions string
	ManageBots   bool
}

func (s *Service) resolveWorktree(ctx context.Context, rec hostdata.Session) (WorktreeTarget, error) {
	if s.opts.Worktrees == nil {
		return WorktreeTarget{}, fmt.Errorf("%w: worktree resolver is unavailable", ErrInvalidRequest)
	}
	target, err := s.opts.Worktrees.ResolveForSession(ctx, rec.WorktreeID)
	if err != nil {
		return WorktreeTarget{}, err
	}
	if target.ID != rec.WorktreeID || target.Path == "" {
		return WorktreeTarget{}, fmt.Errorf("%w: resolver returned a different worktree", ErrWorktreeInconsistent)
	}
	return target, nil
}

// Remove deletes a terminal session and its runtime artifacts. It never
// touches the worktree or branch.
func (s *Service) Remove(ctx context.Context, id string) (RemoveResult, error) {
	if ctx == nil {
		return RemoveResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	rec, err := s.get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return RemoveResult{}, ErrSessionNotFound
		}
		return RemoveResult{}, err
	}
	if rec.State.Active() {
		return RemoveResult{}, ErrLiveSession
	}
	if rt := s.runtimeFor(id); rt != nil && rt.pty != nil && rt.pty.State() == ptyx.StateRunning {
		return RemoveResult{}, ErrStopIncomplete
	}
	if rec.Error != nil && rec.Error.Code == "kill_timeout" {
		return RemoveResult{}, ErrStopIncomplete
	}
	if rt := s.runtimeFor(id); rt != nil {
		if rt.chat != nil {
			s.closeRuntimeChat(ctx, rt, rt.chat)
		}
		s.closePrepared(rt)
		if rt.pty != nil {
			s.removeTerminalProcess(ctx, id, rt.incarnationID, rt)
		}
		s.clearRuntimeFor(id, rt.incarnationID)
	} else if rec.Kind != KindChat && rec.IncarnationID != "" {
		s.removeTerminalProcess(ctx, id, rec.IncarnationID, nil)
	}
	s.activity.Remove(id)
	store, err := s.mustStore()
	if err != nil {
		return RemoveResult{}, err
	}
	if err := store.Sessions().Delete(ctx, rec.ID); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return RemoveResult{}, ErrSessionNotFound
		}
		return RemoveResult{}, err
	}
	_ = store.SessionOwner().Delete(ctx, rec.ID)
	s.removeAgentSessionDir(rec.ID)
	s.removeChatAttachments(rec.ID)
	s.publishRemoved(rec.ID)
	return RemoveResult{SessionID: rec.ID}, nil
}

func (s *Service) removeAgentSessionDir(sessionID string) {
	if s.opts.AgentSessionRoot == "" || !sessionIDPattern.MatchString(sessionID) {
		return
	}
	dir := filepath.Join(s.opts.AgentSessionRoot, sessionID)
	relative, err := filepath.Rel(s.opts.AgentSessionRoot, dir)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return
	}
	_ = os.RemoveAll(dir)
}

func (s *Service) watchExit(sessionID, incarnationID string, ptySession TerminalSession) {
	<-ptySession.Done()
	status, _ := ptySession.ExitStatus()
	s.finalizeExit(sessionID, incarnationID, status)
}

func (s *Service) finalizeExit(sessionID, incarnationID string, status ptyx.ExitStatus) {
	s.mu.Lock()
	shutdown := s.shutdown
	s.mu.Unlock()
	if shutdown {
		return
	}
	store, err := s.mustStore()
	if err != nil {
		return
	}
	rt := s.runtimeFor(sessionID)
	requested := status.Requested || s.stopWasRequested(rt)
	isShell := rt != nil && rt.harness == ShellHarness
	state := StateExited
	var serr *SessionError
	if status.Err != nil {
		state = StateFailed
		code := "exit_error"
		if errors.Is(status.Err, ptyx.ErrKillTimeout) {
			code = "kill_timeout"
		}
		serr = &SessionError{Code: code, Message: status.Err.Error()}
	} else if isShell || status.Requested || requested || status.Code == 0 {
		state = StateExited
	} else {
		state = StateFailed
		serr = &SessionError{Code: "exit_nonzero", Message: fmt.Sprintf("process exited with code %d", status.Code)}
	}
	var code *int
	if status.Code >= 0 {
		value := status.Code
		code = &value
	}
	ok, err := store.Sessions().MarkTerminal(context.Background(), sessionID, incarnationID,
		state, code, requested, serr, s.now())
	if err != nil {
		return
	}
	if rt != nil && rt.incarnationID == incarnationID {
		s.closePrepared(rt)
		deleteOwnerBindingForIncarnation(context.Background(), store, sessionID, incarnationID)
		if rt.pty != nil {
			// The child is already reaped (Terminate/exit); release the owner
			// proxy subscription. A local exited pty stays available for
			// scrollback attachment until Remove or relaunch removes it.
			if s.opts.TerminalOwner != nil {
				_ = rt.pty.Close()
			} else {
				_ = rt.pty.Terminate()
			}
		}
		s.clearRuntimeFor(sessionID, incarnationID)
	}
	if !ok {
		return
	}
	updated, err := store.Sessions().Get(context.Background(), sessionID)
	if err != nil {
		return
	}
	s.publishState(updated)
}
