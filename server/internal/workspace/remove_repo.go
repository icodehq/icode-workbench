package workspace

import (
	"context"
	"errors"
	"fmt"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// RemoveRepository unregisters a repository and its worktree rows. The
// checkout and its files stay on disk. Sessions must be removed first so a
// live agent is never orphaned.
func (s *Service) RemoveRepository(ctx context.Context, repoID string) error {
	repo, err := s.store.Repositories().Get(ctx, repoID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return repoNotFound(repoID)
		}
		return err
	}
	if repo.Preparation != nil && repo.Preparation.State == hostdata.PreparationPreparing {
		return fmt.Errorf("%w: preparation is running", ErrRepoNotReady)
	}
	var removedWorktrees []string
	err = s.store.WithTx(ctx, func(tx *hostdata.Tx) error {
		worktrees, err := tx.Worktrees().ListByRepo(ctx, repoID)
		if err != nil {
			return err
		}
		for _, worktree := range worktrees {
			count, err := tx.Worktrees().CountSessions(ctx, worktree.ID)
			if err != nil {
				return err
			}
			if count > 0 {
				return fmt.Errorf("%w: worktree %s has %d session(s)",
					ErrRepoHasSessions, worktree.ID, count)
			}
		}
		for _, worktree := range worktrees {
			if err := tx.Worktrees().Delete(ctx, worktree.ID); err != nil {
				return err
			}
			removedWorktrees = append(removedWorktrees, worktree.ID)
		}
		return tx.Repositories().Delete(ctx, repoID)
	})
	if err != nil {
		return err
	}
	for _, worktreeID := range removedWorktrees {
		s.invalidateFileIndex(worktreeID)
	}
	s.publishRepoRemoved(repoID)
	return nil
}
