package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// A selected remote branch is refreshed before branching; keep the wait short
// enough that offline creation still falls back to the last fetched ref well
// inside the API's create timeout.
const baseRefRefreshTimeout = 30 * time.Second

type remoteBaseRef struct {
	fullRef string
	remote  string
	branch  string
}

// AddWorktreeRequest creates a managed worktree on a new branch.
type AddWorktreeRequest struct {
	RepoID  string
	Branch  string
	BaseRef string
	// SuggestedBranch is the preferred branch name when Branch is empty (for
	// example "icode/fix-login"). Branch-name collisions get -2, -3, ... up to
	// a bounded number of attempts instead of failing.
	SuggestedBranch string
}

// AddWorktree creates a managed checkout. V1 always creates a new branch.
func (s *Service) AddWorktree(ctx context.Context, req AddWorktreeRequest) (Worktree, error) {
	if ctx == nil {
		return Worktree{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	repo, err := s.GetRepository(ctx, req.RepoID)
	if err != nil {
		return Worktree{}, err
	}
	if !repo.Available {
		return Worktree{}, fmt.Errorf("%w: %s", ErrRepoUnavailable, repo.Problem)
	}
	if repo.Preparation != nil && repo.Preparation.State != "ready" {
		return Worktree{}, fmt.Errorf("%w: %s", ErrRepoNotReady, repo.Preparation.State)
	}
	engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
	if err != nil {
		return Worktree{}, mapRepoOpenError(err)
	}
	baseRef := strings.TrimSpace(req.BaseRef)
	if baseRef == "" {
		baseRef = repo.DefaultBranch
	}
	if baseRef == "" {
		return Worktree{}, fmt.Errorf("%w: base ref is required", ErrInvalidRequest)
	}
	var remoteBase *remoteBaseRef
	if strings.HasPrefix(baseRef, "refs/remotes/") {
		if remotes, remotesErr := engineRepo.Remotes(ctx); remotesErr == nil {
			if parsed, ok := remoteBaseRefFor(baseRef, remotes); ok {
				remoteBase = &parsed
			}
		}
	}
	var refreshErr error
	if remoteBase != nil {
		fetchCtx, cancel := context.WithTimeout(ctx, baseRefRefreshTimeout)
		refreshErr = engineRepo.FetchTrackingRef(fetchCtx, gitx.TrackingFetchInput{
			Remote: remoteBase.remote, Branch: remoteBase.branch,
		})
		cancel()
		if refreshErr != nil {
			// Offline, auth failure or a deleted remote branch: the existing
			// tracking ref, when present, remains a valid base snapshot.
			s.warn("refresh base ref %s: %v", baseRef, refreshErr)
		}
	}
	baseOID, err := engineRepo.ResolveCommit(ctx, baseRef)
	if err != nil {
		if refreshErr != nil {
			return Worktree{}, fmt.Errorf("refresh %s: %w", baseRef, refreshErr)
		}
		if errors.Is(err, gitx.ErrNotFound) || errors.Is(err, gitx.ErrRefNotFound) {
			return Worktree{}, fmt.Errorf("%w: %s", ErrBranchNotFound, baseRef)
		}
		if errors.Is(err, gitx.ErrInvalidArgument) {
			return Worktree{}, fmt.Errorf("%w: invalid base ref %q", ErrInvalidRequest, baseRef)
		}
		return Worktree{}, err
	}
	worktreeID := newID("wt_")
	branch := strings.TrimSpace(req.Branch)
	switch {
	case branch != "":
		if err := branchAvailable(ctx, engineRepo, branch); err != nil {
			return Worktree{}, err
		}
	case strings.TrimSpace(req.SuggestedBranch) != "":
		chosen, err := pickAvailableBranch(ctx, engineRepo, strings.TrimSpace(req.SuggestedBranch))
		if err != nil {
			return Worktree{}, err
		}
		branch = chosen
	default:
		branch = "icode/wt_" + strings.TrimPrefix(worktreeID, "wt_")
		if err := branchAvailable(ctx, engineRepo, branch); err != nil {
			return Worktree{}, err
		}
	}
	path := managedWorktreePath(s.opts.WorktreeRoot, repo.ID, worktreeID)
	if err := managedPath(s.opts.WorktreeRoot, path); err != nil {
		return Worktree{}, err
	}
	if _, err := os.Lstat(path); err == nil {
		return Worktree{}, fmt.Errorf("%w: destination already exists: %s", ErrWorktreeInconsistent, path)
	} else if !errors.Is(err, os.ErrNotExist) {
		return Worktree{}, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return Worktree{}, err
	}

	now := s.now()
	record := hostdata.Worktree{
		ID: worktreeID, RepoID: repo.ID, Kind: hostdata.WorktreeKindManaged,
		Path: path, PathKey: hostdata.PathKey(path), Branch: branch,
		BaseRef: baseRef, BaseOID: baseOID, State: hostdata.WorktreeStateCreating,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := s.store.Worktrees().Insert(ctx, record); err != nil {
		switch {
		case errors.Is(err, hostdata.ErrConflict):
			return Worktree{}, fmt.Errorf("%w: %s", ErrBranchExists, branch)
		default:
			return Worktree{}, err
		}
	}
	fail := func(cause error) (Worktree, error) {
		s.cleanupCreatingWorktree(ctx, engineRepo, record)
		return Worktree{}, cause
	}
	if _, err := engineRepo.AddWorktree(ctx, gitx.AddWorktreeInput{
		Path: path, Branch: branch, BaseOID: baseOID, NewBranch: true,
	}); err != nil {
		return fail(fmt.Errorf("%w: %v", ErrWorktreeRemove, err))
	}
	info, err := s.worktreeInfo(ctx, engineRepo, path)
	if err != nil {
		return fail(fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err))
	}
	if info == nil {
		return fail(fmt.Errorf("%w: new worktree is not registered", ErrWorktreeInconsistent))
	}
	checkout, err := s.git.OpenWorktree(ctx, path)
	if err != nil {
		return fail(fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err))
	}
	head, err := checkout.Head(ctx)
	if err != nil {
		return fail(fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err))
	}
	if head.Branch != branch {
		return fail(fmt.Errorf("%w: worktree branch is %q, want %q", ErrWorktreeInconsistent, head.Branch, branch))
	}
	// Orca parity: only a branch whose name matches the remote branch adopts
	// its upstream. Generated session branches stay untracked.
	if remoteBase != nil && branch == remoteBase.branch {
		if err := engineRepo.SetUpstream(ctx, branch, remoteBase.fullRef); err != nil {
			s.warn("set upstream for %s: %v", branch, err)
		}
	}
	ok, err := s.store.Worktrees().UpdateStateCAS(ctx, record.ID,
		[]hostdata.WorktreeState{hostdata.WorktreeStateCreating},
		hostdata.WorktreeStateReady, "", now)
	if err != nil {
		return fail(err)
	}
	if !ok {
		return fail(fmt.Errorf("%w: worktree state changed during creation", ErrWorktreeInconsistent))
	}
	s.publishWorktreeChanged(record.ID)
	return s.GetWorktree(ctx, record.ID)
}

// remoteBaseRefFor matches a full refs/remotes ref against the configured
// remotes. Remote names can contain slashes, so longest prefix wins.
func remoteBaseRefFor(baseRef string, remotes []gitx.Remote) (remoteBaseRef, bool) {
	const prefix = "refs/remotes/"
	if !strings.HasPrefix(baseRef, prefix) {
		return remoteBaseRef{}, false
	}
	rest := strings.TrimPrefix(baseRef, prefix)
	remoteName := ""
	for _, remote := range remotes {
		if remote.Name == "" || !strings.HasPrefix(rest, remote.Name+"/") {
			continue
		}
		if len(remote.Name) > len(remoteName) {
			remoteName = remote.Name
		}
	}
	if remoteName == "" {
		return remoteBaseRef{}, false
	}
	branch := strings.TrimPrefix(rest, remoteName+"/")
	if branch == "" {
		return remoteBaseRef{}, false
	}
	return remoteBaseRef{fullRef: baseRef, remote: remoteName, branch: branch}, true
}

func (s *Service) cleanupCreatingWorktree(ctx context.Context, repo *gitx.Repository, record hostdata.Worktree) {
	if _, err := os.Stat(record.Path); err == nil {
		if err := repo.RemoveWorktree(ctx, gitx.RemoveWorktreeInput{Path: record.Path, Force: true}); err != nil {
			s.warn("cleanup worktree %s: %v", record.ID, err)
			if stateErr := s.store.Worktrees().UpdateState(ctx, record.ID,
				hostdata.WorktreeStateInconsistent, "cleanup failed: "+err.Error(), s.now()); stateErr != nil {
				s.warn("mark worktree %s inconsistent: %v", record.ID, stateErr)
			}
			return
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		s.warn("inspect worktree %s for cleanup: %v", record.ID, err)
		return
	}
	_ = repo.PruneWorktrees(ctx)
	if err := s.store.Worktrees().Delete(ctx, record.ID); err != nil {
		s.warn("delete worktree %s during cleanup: %v", record.ID, err)
	}
}

func (s *Service) worktreeInfo(ctx context.Context, repo *gitx.Repository, path string) (*gitx.WorktreeInfo, error) {
	infos, err := repo.Worktrees(ctx)
	if err != nil {
		return nil, err
	}
	for i := range infos {
		if samePathKey(infos[i].Path, path) {
			return &infos[i], nil
		}
	}
	return nil, nil
}

func (s *Service) warn(format string, args ...any) {
	s.opts.Warnf(format, args...)
}
