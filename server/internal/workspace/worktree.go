package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// ListWorktrees returns worktrees for one repository, or every worktree when
// repoID is empty.
func (s *Service) ListWorktrees(ctx context.Context, repoID string) ([]Worktree, error) {
	var records []hostdata.Worktree
	var err error
	if repoID == "" {
		records, err = s.store.Worktrees().ListAll(ctx)
	} else {
		if _, err := s.GetRepository(ctx, repoID); err != nil {
			return nil, err
		}
		records, err = s.store.Worktrees().ListByRepo(ctx, repoID)
	}
	if err != nil {
		return nil, err
	}
	return s.worktreeViews(ctx, records), nil
}

// GetWorktree returns one worktree.
func (s *Service) GetWorktree(ctx context.Context, id string) (Worktree, error) {
	record, err := s.store.Worktrees().Get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Worktree{}, worktreeNotFound(id)
		}
		return Worktree{}, err
	}
	views := s.worktreeViews(ctx, []hostdata.Worktree{record})
	return views[0], nil
}

// ResolveForSession validates that a worktree is ready and returns the narrow
// reference the session runtime needs.
func (s *Service) ResolveForSession(ctx context.Context, worktreeID string) (hostdata.WorktreeTarget, error) {
	record, err := s.store.Worktrees().Get(ctx, worktreeID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return hostdata.WorktreeTarget{}, worktreeNotFound(worktreeID)
		}
		return hostdata.WorktreeTarget{}, err
	}
	if record.State != hostdata.WorktreeStateReady {
		return hostdata.WorktreeTarget{}, fmt.Errorf("%w: worktree %s is %s", ErrWorktreeNotReady, record.ID, record.State)
	}
	if record.Kind == hostdata.WorktreeKindManaged {
		want := managedWorktreePath(s.opts.WorktreeRoot, record.RepoID, record.ID)
		if err := managedPath(s.opts.WorktreeRoot, record.Path); err != nil {
			return hostdata.WorktreeTarget{}, err
		}
		if !samePath(record.Path, want) {
			return hostdata.WorktreeTarget{}, fmt.Errorf("%w: stored path does not match the managed path", ErrWorktreeInconsistent)
		}
	} else {
		repo, err := s.store.Repositories().Get(ctx, record.RepoID)
		if err != nil {
			return hostdata.WorktreeTarget{}, fmt.Errorf("%w: repository row is missing", ErrWorktreeInconsistent)
		}
		if !samePathKey(record.Path, repo.Path) {
			return hostdata.WorktreeTarget{}, fmt.Errorf("%w: primary path does not match the repository", ErrWorktreeInconsistent)
		}
	}
	if _, err := os.Stat(record.Path); err != nil {
		return hostdata.WorktreeTarget{}, fmt.Errorf("%w: %s", ErrWorktreeMissing, record.Path)
	}
	checkout, err := s.git.OpenWorktree(ctx, record.Path)
	if err != nil {
		return hostdata.WorktreeTarget{}, fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err)
	}
	head, err := checkout.Head(ctx)
	if err != nil {
		return hostdata.WorktreeTarget{}, fmt.Errorf("%w: %v", ErrWorktreeInconsistent, err)
	}
	if head.Unborn || head.Detached || head.Branch != record.Branch {
		return hostdata.WorktreeTarget{}, fmt.Errorf("%w: checkout branch does not match %q", ErrWorktreeInconsistent, record.Branch)
	}
	return hostdata.WorktreeTarget{ID: record.ID, Path: record.Path}, nil
}

// ResolveSessionDirectory validates one existing directory inside a ready
// worktree and returns its canonical relative spelling plus absolute host path.
func (s *Service) ResolveSessionDirectory(
	ctx context.Context,
	worktreeID, cwd string,
) (hostdata.WorktreeDirectory, error) {
	if ctx == nil {
		return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	target, err := s.ResolveForSession(ctx, worktreeID)
	if err != nil {
		return hostdata.WorktreeDirectory{}, err
	}
	if cwd == "" {
		return hostdata.WorktreeDirectory{WorktreeID: target.ID, Path: target.Path}, nil
	}
	if s.files == nil {
		return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	handle, err := s.files.Open(target.Path)
	if err != nil {
		return hostdata.WorktreeDirectory{}, err
	}
	defer handle.Close()
	resolved, err := handle.ResolveDirectory(ctx, cwd)
	if err != nil {
		return hostdata.WorktreeDirectory{}, err
	}
	return hostdata.WorktreeDirectory{
		WorktreeID: target.ID,
		Relative:   resolved.Path,
		Path:       resolved.Absolute,
	}, nil
}

func (s *Service) worktreeViews(ctx context.Context, records []hostdata.Worktree) []Worktree {
	locked := make(map[string]bool)
	seenRepos := make(map[string]bool)
	for _, record := range records {
		if seenRepos[record.RepoID] {
			continue
		}
		seenRepos[record.RepoID] = true
		repo, err := s.store.Repositories().Get(ctx, record.RepoID)
		if err != nil {
			continue
		}
		engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
		if err != nil {
			continue
		}
		infos, err := engineRepo.Worktrees(ctx)
		if err != nil {
			continue
		}
		for _, info := range infos {
			locked[hostdata.PathKey(info.Path)] = info.Locked != ""
		}
	}
	out := make([]Worktree, 0, len(records))
	for _, record := range records {
		out = append(out, Worktree{
			ID: record.ID, RepoID: record.RepoID, Kind: record.Kind,
			Path: record.Path, PathKey: record.PathKey, Branch: record.Branch,
			BaseRef: record.BaseRef, BaseOID: record.BaseOID, State: record.State,
			StateDetail: record.StateDetail,
			Locked:      locked[hostdata.PathKey(record.Path)],
			CreatedAt:   record.CreatedAt, UpdatedAt: record.UpdatedAt,
		})
	}
	return out
}
