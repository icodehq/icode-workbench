package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// RemovalPreview describes what removing a worktree would discard.
type RemovalPreview struct {
	PathExists      bool
	DirtyFiles      int
	DirtyExact      bool
	UnmergedCommits int
	Branch          string
	BranchExists    bool
}

// RemoveWorktreeResult reports the checkout and branch removal outcome.
type RemoveWorktreeResult struct {
	WorktreeID        string
	BranchDeleted     bool
	BranchDeleteError string
}

// PreviewRemoval inspects a managed worktree without changing it.
func (s *Service) PreviewRemoval(ctx context.Context, worktreeID string) (RemovalPreview, error) {
	record, err := s.store.Worktrees().Get(ctx, worktreeID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return RemovalPreview{}, worktreeNotFound(worktreeID)
		}
		return RemovalPreview{}, err
	}
	if err := s.validateManagedWorktree(record); err != nil {
		return RemovalPreview{}, err
	}
	repo, err := s.store.Repositories().Get(ctx, record.RepoID)
	if err != nil {
		return RemovalPreview{}, fmt.Errorf("%w: repository row is missing", ErrWorktreeInconsistent)
	}
	engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
	if err != nil {
		return RemovalPreview{}, mapRepoOpenError(err)
	}
	preview := RemovalPreview{Branch: record.Branch}
	if _, err := os.Stat(record.Path); err == nil {
		preview.PathExists = true
		checkout, err := s.git.OpenWorktree(ctx, record.Path)
		if err != nil {
			return RemovalPreview{}, fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err)
		}
		status, err := checkout.Status(ctx, gitx.StatusOptions{})
		if err != nil {
			return RemovalPreview{}, err
		}
		preview.DirtyFiles = status.StatusLength
		preview.DirtyExact = !status.LimitHit
	} else if !errors.Is(err, os.ErrNotExist) {
		return RemovalPreview{}, err
	}
	if record.Branch != "" {
		branchOID, err := engineRepo.ResolveRef(ctx, "refs/heads/"+record.Branch)
		if err == nil {
			preview.BranchExists = true
			if primaryOID, headErr := engineRepo.ResolveCommit(ctx, "HEAD"); headErr == nil {
				if count, countErr := engineRepo.RevListCount(ctx, primaryOID+".."+branchOID); countErr == nil {
					preview.UnmergedCommits = count
				}
			}
		} else if !errors.Is(err, gitx.ErrRefNotFound) {
			return RemovalPreview{}, err
		}
	}
	return preview, nil
}

// RemoveWorktree removes a managed checkout. It refuses to remove the primary
// checkout or a worktree that still has sessions.
func (s *Service) RemoveWorktree(ctx context.Context, worktreeID string, deleteBranch bool) (RemoveWorktreeResult, error) {
	record, err := s.store.Worktrees().Get(ctx, worktreeID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return RemoveWorktreeResult{}, worktreeNotFound(worktreeID)
		}
		return RemoveWorktreeResult{}, err
	}
	if err := s.validateManagedWorktree(record); err != nil {
		return RemoveWorktreeResult{}, err
	}
	var previous hostdata.Worktree
	if err := s.store.WithTx(ctx, func(tx *hostdata.Tx) error {
		var err error
		previous, err = tx.BeginWorktreeRemoval(ctx, record.ID, s.now())
		return err
	}); err != nil {
		switch {
		case errors.Is(err, hostdata.ErrPrimaryWorktree):
			return RemoveWorktreeResult{}, ErrWorktreePrimary
		case errors.Is(err, hostdata.ErrWorktreeHasSessions):
			return RemoveWorktreeResult{}, ErrWorktreeHasSessions
		case errors.Is(err, hostdata.ErrWorktreeNotReady):
			return RemoveWorktreeResult{}, ErrWorktreeNotReady
		case errors.Is(err, hostdata.ErrNotFound):
			return RemoveWorktreeResult{}, worktreeNotFound(worktreeID)
		default:
			return RemoveWorktreeResult{}, err
		}
	}
	restore := func(cause error) (RemoveWorktreeResult, error) {
		s.restoreWorktree(ctx, previous)
		return RemoveWorktreeResult{}, cause
	}

	repo, err := s.store.Repositories().Get(ctx, record.RepoID)
	if err != nil {
		return restore(fmt.Errorf("%w: repository row is missing", ErrWorktreeInconsistent))
	}
	engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
	if err != nil {
		return restore(fmt.Errorf("%w: %v", ErrRepoUnavailable, err))
	}
	branchMatches := false
	pathExists := true
	if _, err := os.Stat(record.Path); errors.Is(err, os.ErrNotExist) {
		pathExists = false
	} else if err != nil {
		return restore(err)
	}
	if pathExists {
		info, err := s.worktreeInfo(ctx, engineRepo, record.Path)
		if err != nil {
			return restore(fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err))
		}
		if info == nil {
			return restore(fmt.Errorf("%w: path is not a registered worktree", ErrWorktreeInconsistent))
		}
		if info.Locked != "" {
			return restore(fmt.Errorf("%w: %s", ErrWorktreeLocked, info.Locked))
		}
		if checkout, err := s.git.OpenWorktree(ctx, record.Path); err == nil {
			if head, err := checkout.Head(ctx); err == nil && head.Branch == record.Branch {
				branchMatches = true
			}
		}
		if err := engineRepo.RemoveWorktree(ctx, gitx.RemoveWorktreeInput{
			Path: record.Path, Force: true,
		}); err != nil {
			return restore(fmt.Errorf("%w: %v", ErrWorktreeRemove, err))
		}
	} else {
		_ = engineRepo.PruneWorktrees(ctx)
	}

	result := RemoveWorktreeResult{WorktreeID: record.ID}
	if deleteBranch && record.Branch != "" {
		// A missing checkout has no HEAD to compare. When the person asks to
		// delete the branch while cleaning up a missing worktree, trust the
		// stored branch name; git still refuses to delete a branch checked out
		// elsewhere.
		if branchMatches || !pathExists {
			if err := engineRepo.DeleteBranch(ctx, record.Branch, true); err != nil {
				result.BranchDeleteError = err.Error()
				s.warn("delete branch %s for worktree %s: %v", record.Branch, record.ID, err)
			} else {
				result.BranchDeleted = true
			}
		} else if _, err := engineRepo.ResolveRef(ctx, "refs/heads/"+record.Branch); err == nil {
			result.BranchDeleteError = "worktree HEAD did not match the stored branch; branch was not deleted"
			s.warn("worktree %s branch changed; leaving %s in place", record.ID, record.Branch)
		}
	}
	if err := s.store.Worktrees().Delete(ctx, record.ID); err != nil {
		return RemoveWorktreeResult{}, fmt.Errorf("%w: delete worktree row: %v", ErrWorktreeRemove, err)
	}
	s.invalidateFileIndex(record.ID)
	s.publishWorktreeRemoved(record.ID)
	return result, nil
}

func (s *Service) validateManagedWorktree(record hostdata.Worktree) error {
	if record.Kind == hostdata.WorktreeKindPrimary {
		return fmt.Errorf("%w: %s", ErrWorktreePrimary, record.ID)
	}
	if err := managedPath(s.opts.WorktreeRoot, record.Path); err != nil {
		return err
	}
	want := managedWorktreePath(s.opts.WorktreeRoot, record.RepoID, record.ID)
	if !samePath(record.Path, want) {
		return fmt.Errorf("%w: stored path does not match the managed path", ErrWorktreeInconsistent)
	}
	return nil
}

func (s *Service) restoreWorktree(ctx context.Context, previous hostdata.Worktree) {
	if err := s.store.Worktrees().UpdateState(ctx, previous.ID, previous.State, previous.StateDetail, s.now()); err != nil {
		s.warn("restore worktree %s state: %v", previous.ID, err)
	}
}
