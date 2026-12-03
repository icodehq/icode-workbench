package session

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

// Get returns one session snapshot.
func (s *Service) Get(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	st, err := s.mustStore()
	if err != nil {
		return Snapshot{}, err
	}
	rec, err := st.get(ctx, id)
	if err != nil {
		return Snapshot{}, err
	}
	return s.snapshot(rec), nil
}

// List returns all session snapshots ordered by ID.
func (s *Service) List(ctx context.Context) ([]Snapshot, error) {
	if ctx == nil {
		return nil, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	st, err := s.mustStore()
	if err != nil {
		return nil, err
	}
	records, err := st.list(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Snapshot, 0, len(records))
	for _, rec := range records {
		out = append(out, s.snapshot(rec))
	}
	return out, nil
}

// Stop terminates a live PTY while retaining its exited snapshot.
func (s *Service) Stop(ctx context.Context, id string) (Snapshot, error) {
	if ctx == nil {
		return Snapshot{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	st, err := s.mustStore()
	if err != nil {
		return Snapshot{}, err
	}
	rec, err := st.get(ctx, id)
	if err != nil {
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
	rt := s.runtimeFor(id)
	if rt == nil || rt.incarnationID != rec.IncarnationID || rt.pty == nil {
		return s.snapshot(rec), ErrTerminalUnavailable
	}
	s.markStopRequested(id, rec.IncarnationID)
	termErr := rt.pty.Terminate()
	status, _ := rt.pty.ExitStatus()
	s.finalizeExit(id, rec.IncarnationID, status)
	updated, getErr := st.get(ctx, id)
	if getErr != nil {
		return Snapshot{}, getErr
	}
	return s.snapshot(updated), termErr
}

// Resume relaunches a terminal session's harness conversation.
func (s *Service) Resume(ctx context.Context, id string) (LaunchResult, error) {
	return s.relaunch(ctx, id, true)
}

// Restart relaunches a terminal session with a fresh conversation.
func (s *Service) Restart(ctx context.Context, id string) (LaunchResult, error) {
	return s.relaunch(ctx, id, false)
}

func (s *Service) relaunch(ctx context.Context, id string, resume bool) (LaunchResult, error) {
	if ctx == nil {
		return LaunchResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	st, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	rec, err := st.get(ctx, id)
	if err != nil {
		return LaunchResult{}, err
	}
	if rec.State.Active() {
		return LaunchResult{}, ErrLiveSession
	}
	if rt := s.runtimeFor(id); rt != nil && rt.pty != nil && rt.pty.State() == ptyx.StateRunning {
		return LaunchResult{}, ErrStopIncomplete
	}
	if _, err := s.validateExistingWorktree(ctx, rec); err != nil {
		return LaunchResult{}, err
	}
	def, detection, err := s.detect(ctx, rec.Harness)
	if err != nil {
		return LaunchResult{}, err
	}
	providerCfg, providerPlan, err := s.resolveProvider(ctx, rec.Harness, rec.ProviderID)
	if err != nil {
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
	ok, err := st.markStartingWithToken(ctx, rec.ID, incarnationID, token, s.nowMillis())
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
			_ = s.pty.Remove(oldIncarnation)
		}
		s.setRuntime(id, nil)
	}
	cols, rows := defaultDimensions(0, 0)
	return s.launch(ctx, rec, def, detection, providerCfg, providerPlan, extra, cols, rows)
}

func (s *Service) validateExistingWorktree(ctx context.Context, rec record) (*gitx.Repository, error) {
	if err := managedPath(s.opts.WorktreeRoot, rec.WorktreePath); err != nil {
		return nil, err
	}
	if !samePath(rec.WorktreePath, managedWorktreePath(s.opts.WorktreeRoot, rec.RepoID, rec.WorktreeID)) {
		return nil, fmt.Errorf("%w: stored path is not the managed session path", ErrWorktreeInconsistent)
	}
	if info, err := os.Stat(rec.WorktreePath); err != nil || !info.IsDir() {
		if err == nil {
			err = errors.New("not a directory")
		}
		return nil, fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err)
	}
	repo, err := s.git.OpenRepository(ctx, rec.RepoPath)
	if err != nil {
		return nil, err
	}
	info, err := worktreeInfo(ctx, repo, rec.WorktreePath)
	if err != nil {
		return nil, err
	}
	if info == nil {
		return nil, fmt.Errorf("%w: worktree is not registered", ErrWorktreeInconsistent)
	}
	if info.Locked != "" {
		return nil, fmt.Errorf("%w: %s", ErrWorktreeLocked, info.Locked)
	}
	head, err := worktreeHead(ctx, s.git, rec.WorktreePath)
	if err != nil {
		return nil, err
	}
	if rec.Branch != branchForSession(rec.ID) || head != rec.Branch {
		return nil, fmt.Errorf("%w: worktree branch is %q, want %q", ErrWorktreeInconsistent, head, rec.Branch)
	}
	return repo, nil
}

// Remove force-deletes the managed worktree and then the session row.
func (s *Service) Remove(ctx context.Context, id string, opts RemoveOptions) (RemoveResult, error) {
	if ctx == nil {
		return RemoveResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	lock := s.lockFor(id)
	lock.Lock()
	defer lock.Unlock()
	st, err := s.mustStore()
	if err != nil {
		return RemoveResult{}, err
	}
	rec, err := st.get(ctx, id)
	if err != nil {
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
	if rec.Branch != branchForSession(rec.ID) {
		return RemoveResult{}, fmt.Errorf("%w: branch is not the session branch", ErrWorktreeInconsistent)
	}
	if err := managedPath(s.opts.WorktreeRoot, rec.WorktreePath); err != nil {
		return RemoveResult{}, err
	}
	if !samePath(rec.WorktreePath, managedWorktreePath(s.opts.WorktreeRoot, rec.RepoID, rec.WorktreeID)) {
		return RemoveResult{}, fmt.Errorf("%w: stored path is not the managed session path", ErrWorktreeInconsistent)
	}
	repo, err := s.git.OpenRepository(ctx, rec.RepoPath)
	if err != nil {
		return RemoveResult{}, err
	}
	result := RemoveResult{SessionID: rec.ID, DiscardedFilesExact: true, DiscardedCommitsExact: true}
	if _, statErr := os.Lstat(rec.WorktreePath); statErr == nil {
		head, headErr := worktreeHead(ctx, s.git, rec.WorktreePath)
		if headErr != nil {
			return RemoveResult{}, headErr
		}
		if head != rec.Branch {
			return RemoveResult{}, fmt.Errorf("%w: worktree branch is %q, want %q", ErrWorktreeInconsistent, head, rec.Branch)
		}
		result.DiscardedFiles, result.DiscardedFilesExact = worktreeStatus(ctx, s.git, rec.WorktreePath)
		if opts.DeleteBranch {
			result.DiscardedCommits, result.DiscardedCommitsExact = unmergedCommits(ctx, repo, rec.Branch)
		}
		removed, err := forceRemoveWorktree(ctx, repo, s.opts.WorktreeRoot, rec)
		if err != nil {
			return RemoveResult{}, err
		}
		result.WorktreeRemoved = removed
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return RemoveResult{}, statErr
	} else {
		_ = repo.PruneWorktrees(ctx)
		result.DiscardedFilesExact = true
	}
	if opts.DeleteBranch {
		_, refErr := repo.ResolveRef(ctx, "refs/heads/"+rec.Branch)
		if errors.Is(refErr, gitx.ErrRefNotFound) {
			result.BranchDeleted = false
		} else if refErr != nil {
			result.BranchRetained = true
			result.BranchDeleteError = sanitizeError(refErr)
		} else if err := repo.DeleteBranch(ctx, rec.Branch, true); err != nil {
			result.BranchRetained = true
			result.BranchDeleteError = sanitizeError(err)
		} else {
			result.BranchDeleted = true
		}
	} else {
		result.BranchRetained = true
	}
	if rt := s.runtimeFor(id); rt != nil {
		s.closePrepared(rt)
		if rt.pty != nil {
			_ = s.pty.Remove(rt.incarnationID)
		}
		s.setRuntime(id, nil)
	}
	s.activity.Remove(id)
	if err := st.delete(ctx, id); err != nil {
		return result, err
	}
	s.removeAgentSessionDir(rec.ID)
	s.publishRemoved(id)
	return result, nil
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

func (s *Service) watchExit(sessionID, incarnationID string, ptySession *ptyx.Session) {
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
	st, err := s.mustStore()
	if err != nil {
		return
	}
	rt := s.runtimeFor(sessionID)
	requested := status.Requested || s.stopWasRequested(rt)
	state := StateExited
	serr := (*SessionError)(nil)
	if status.Err != nil {
		state = StateFailed
		code := "exit_error"
		if errors.Is(status.Err, ptyx.ErrKillTimeout) {
			code = "kill_timeout"
		}
		serr = &SessionError{Code: code, Message: status.Err.Error()}
	} else if status.Requested || requested || status.Code == 0 {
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
	ok, err := st.markTerminal(context.Background(), sessionID, incarnationID, state, code, requested, serr, s.nowMillis())
	if err != nil || !ok {
		return
	}
	if rt != nil && rt.incarnationID == incarnationID {
		s.closePrepared(rt)
	}
	updated, err := st.get(context.Background(), sessionID)
	if err != nil {
		return
	}
	s.publishState(updated)
}
