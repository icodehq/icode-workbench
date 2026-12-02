package gitx

import (
	"context"
	"fmt"
	"path/filepath"
)

// listWorktreesAt runs `worktree list --porcelain` in dir.
func (e *Engine) listWorktreesAt(ctx context.Context, dir string) ([]WorktreeInfo, error) {
	out, err := e.runText(ctx, dir, e.cmd(ClassObserve, "worktree list", "worktree", "list", "--porcelain"))
	if err != nil {
		return nil, err
	}
	return parseWorktreeList(out), nil
}

// Worktrees lists every worktree registered for the repository.
func (r *Repository) Worktrees(ctx context.Context) ([]WorktreeInfo, error) {
	return r.engine.listWorktreesAt(ctx, r.root)
}

// AddWorktreeInput creates a worktree on a new or existing branch.
type AddWorktreeInput struct {
	Path   string
	Branch string
	// BaseOID is required when NewBranch is true.
	BaseOID   string
	NewBranch bool
}

// AddWorktree creates a worktree and verifies the result.
func (r *Repository) AddWorktree(ctx context.Context, in AddWorktreeInput) (*Worktree, error) {
	if err := validateBranchNameInput(in.Branch); err != nil {
		return nil, err
	}
	if in.NewBranch {
		if err := r.CheckRefFormat(ctx, in.Branch, false); err != nil {
			return nil, err
		}
	}
	abs, err := filepath.Abs(in.Path)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	if _, statErr := r.engine.opts.Host.Stat(abs); statErr == nil {
		return nil, fmt.Errorf("%w: destination already exists: %s", ErrWorktreeCreate, abs)
	}

	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return nil, err
	}
	defer release()

	args := []string{"worktree", "add"}
	if in.NewBranch {
		if in.BaseOID == "" {
			return nil, fmt.Errorf("%w: BaseOID is required for a new branch", ErrInvalidArgument)
		}
		base, resolveErr := r.ResolveCommit(ctx, in.BaseOID)
		if resolveErr != nil {
			return nil, resolveErr
		}
		args = append(args, "-b", in.Branch, abs, base)
	} else {
		if _, verifyErr := r.ResolveRef(ctx, "refs/heads/"+in.Branch); verifyErr != nil {
			return nil, verifyErr
		}
		args = append(args, abs, in.Branch)
	}
	cmd := r.engine.withLongPaths(r.engine.cmd(ClassRef, "worktree add", args...))
	if _, err := r.engine.run(ctx, r.root, cmd); err != nil {
		return nil, withSentinel(ErrWorktreeCreate, err)
	}

	wt, err := r.engine.OpenWorktree(ctx, abs)
	if err != nil {
		return nil, withSentinel(ErrWorktreeCreate, err)
	}
	head, err := wt.Head(ctx)
	if err != nil {
		return nil, withSentinel(ErrWorktreeCreate, err)
	}
	if in.NewBranch && head.OID != "" && in.BaseOID != "" {
		if base, resolveErr := r.ResolveCommit(ctx, in.BaseOID); resolveErr == nil && head.OID != base {
			return nil, fmt.Errorf("%w: new worktree HEAD %s does not match base %s", ErrWorktreeInconsistent, head.OID, base)
		}
	}
	return wt, nil
}

// RemoveWorktreeInput removes a registered worktree.
type RemoveWorktreeInput struct {
	Path  string
	Force bool
}

// RemoveWorktree removes a worktree, then prunes stale registrations.
func (r *Repository) RemoveWorktree(ctx context.Context, in RemoveWorktreeInput) error {
	abs, err := filepath.Abs(in.Path)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()

	infos, listErr := r.engine.listWorktreesAt(ctx, r.root)
	if listErr != nil {
		return listErr
	}
	found := false
	for _, info := range infos {
		if samePath(r.engine.opts.Host, info.Path, abs, r.engine.opts.Platform) {
			found = true
			if info.Locked != "" {
				return fmt.Errorf("%w: %s (%s)", ErrWorktreeLocked, info.Path, info.Locked)
			}
			break
		}
	}
	if !found {
		return fmt.Errorf("%w: %s is not a registered worktree", ErrWorktreeInconsistent, abs)
	}

	args := []string{"worktree", "remove"}
	if in.Force {
		args = append(args, "--force")
	}
	args = append(args, abs)
	cmd := r.engine.withLongPaths(r.engine.cmd(ClassRef, "worktree remove", args...))
	if _, runErr := r.engine.run(ctx, r.root, cmd); runErr != nil {
		return withSentinel(ErrDirtyWorktree, runErr)
	}
	// Best effort: the registration may outlive the directory.
	pruneCmd := r.engine.withLongPaths(r.engine.cmd(ClassRef, "worktree prune", "worktree", "prune"))
	pruneCmd.allowTruncated = true
	_, _ = r.engine.run(ctx, r.root, pruneCmd)
	return nil
}

// PruneWorktrees removes stale worktree registrations.
func (r *Repository) PruneWorktrees(ctx context.Context) error {
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	cmd := r.engine.withLongPaths(r.engine.cmd(ClassRef, "worktree prune", "worktree", "prune"))
	_, err = r.engine.run(ctx, r.root, cmd)
	return err
}

// RepairWorktree repairs worktree links (requires Git >= 2.30).
func (r *Repository) RepairWorktree(ctx context.Context, dir string) error {
	if err := r.engine.requireVersion(ctx, 2, 30); err != nil {
		return err
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	cmd := r.engine.withLongPaths(r.engine.cmd(ClassRef, "worktree repair", "worktree", "repair", abs))
	_, err = r.engine.run(ctx, r.root, cmd)
	return err
}

// ReindexWorktree rebuilds a checkout's index with a mixed reset. It is the
// primitive the future worktree health service uses after repairing links.
func (r *Repository) ReindexWorktree(ctx context.Context, dir string) error {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	if _, statErr := r.engine.opts.Host.Stat(abs); statErr != nil {
		return fmt.Errorf("%w: %s: %v", ErrWorktreeInconsistent, abs, statErr)
	}
	wt, err := r.engine.OpenWorktree(ctx, abs)
	if err != nil {
		return fmt.Errorf("%w: %s: %v", ErrWorktreeInconsistent, abs, err)
	}
	release, err := wt.queue.acquire(ctx, "worktree:"+wt.Dir())
	if err != nil {
		return err
	}
	defer release()
	cmd := r.engine.cmd(ClassMutate, "reset", "reset")
	_, err = r.engine.run(ctx, abs, cmd)
	return err
}

// validateBranchNameInput performs cheap lexical checks; Git's
// check-ref-format is the authoritative validation used by callers.
func validateBranchNameInput(name string) error {
	if name == "" {
		return fmt.Errorf("%w: branch must not be empty", ErrInvalidArgument)
	}
	if name[0] == '-' {
		return fmt.Errorf("%w: branch must not start with '-'", ErrInvalidArgument)
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("%w: branch contains a control character", ErrInvalidArgument)
		}
	}
	return nil
}
