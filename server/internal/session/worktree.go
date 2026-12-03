package session

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

func managedWorktreePath(root, repoID, worktreeID string) string {
	return filepath.Join(filepath.Clean(root), repoID, worktreeID)
}

func managedPath(root, path string) error {
	root = filepath.Clean(root)
	path = filepath.Clean(path)
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("%w: path is outside the managed worktree root", ErrWorktreeInconsistent)
	}
	return nil
}

func samePath(a, b string) bool {
	a = filepath.Clean(a)
	b = filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

func branchAvailable(ctx context.Context, repo *gitx.Repository, branch string) error {
	if err := repo.CheckRefFormat(ctx, branch, false); err != nil {
		return err
	}
	if _, err := repo.ResolveRef(ctx, "refs/heads/"+branch); err == nil {
		return fmt.Errorf("%w: branch %q already exists", ErrInvalidRequest, branch)
	} else if !errors.Is(err, gitx.ErrRefNotFound) {
		return err
	}
	return nil
}

func createWorktree(ctx context.Context, repo *gitx.Repository, root, repoID, worktreeID, branch, baseOID string) (string, error) {
	path := managedWorktreePath(root, repoID, worktreeID)
	if err := managedPath(root, path); err != nil {
		return "", err
	}
	if _, err := os.Lstat(path); err == nil {
		return "", fmt.Errorf("%w: destination already exists", ErrWorktreeInconsistent)
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	wt, err := repo.AddWorktree(ctx, gitx.AddWorktreeInput{
		Path: path, Branch: branch, BaseOID: baseOID, NewBranch: true,
	})
	if err != nil {
		return "", err
	}
	info, err := worktreeInfo(ctx, repo, path)
	if err != nil {
		return "", err
	}
	if info == nil {
		return "", fmt.Errorf("%w: new worktree is not registered", ErrWorktreeInconsistent)
	}
	head, err := wt.Head(ctx)
	if err != nil {
		return "", err
	}
	if head.Branch != branch {
		return "", fmt.Errorf("%w: worktree branch is %q, want %q", ErrWorktreeInconsistent, head.Branch, branch)
	}
	return path, nil
}

func worktreeInfo(ctx context.Context, repo *gitx.Repository, path string) (*gitx.WorktreeInfo, error) {
	infos, err := repo.Worktrees(ctx)
	if err != nil {
		return nil, err
	}
	for i := range infos {
		if samePath(infos[i].Path, path) {
			return &infos[i], nil
		}
	}
	return nil, nil
}

func worktreeHead(ctx context.Context, engine *gitx.Engine, path string) (string, error) {
	wt, err := engine.OpenWorktree(ctx, path)
	if err != nil {
		return "", err
	}
	head, err := wt.Head(ctx)
	if err != nil {
		return "", err
	}
	return head.Branch, nil
}

func worktreeStatus(ctx context.Context, engine *gitx.Engine, path string) (files int, exact bool) {
	wt, err := engine.OpenWorktree(ctx, path)
	if err != nil {
		return 0, false
	}
	status, err := wt.Status(ctx, gitx.StatusOptions{})
	if err != nil {
		return 0, false
	}
	return status.StatusLength, !status.LimitHit
}

func unmergedCommits(ctx context.Context, repo *gitx.Repository, branch string) (int, bool) {
	primary, err := repo.ResolveCommit(ctx, "HEAD")
	if err != nil {
		return 0, false
	}
	branchOID, err := repo.ResolveRef(ctx, "refs/heads/"+branch)
	if err != nil {
		return 0, false
	}
	count, err := repo.RevListCount(ctx, primary+".."+branchOID)
	if err != nil {
		return 0, false
	}
	return count, true
}

func forceRemoveWorktree(ctx context.Context, repo *gitx.Repository, root string, rec record) (bool, error) {
	path := rec.WorktreePath
	if err := managedPath(root, path); err != nil {
		return false, err
	}
	if !samePath(path, managedWorktreePath(root, rec.RepoID, rec.WorktreeID)) {
		return false, fmt.Errorf("%w: stored path does not match the managed session path", ErrWorktreeInconsistent)
	}
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		_ = repo.PruneWorktrees(ctx)
		return false, nil
	} else if err != nil {
		return false, err
	}
	info, err := worktreeInfo(ctx, repo, path)
	if err != nil {
		return false, err
	}
	if info == nil {
		return false, fmt.Errorf("%w: path is not a registered worktree", ErrWorktreeInconsistent)
	}
	if info.Locked != "" {
		return false, fmt.Errorf("%w: %s", ErrWorktreeLocked, info.Locked)
	}
	if err := repo.RemoveWorktree(ctx, gitx.RemoveWorktreeInput{Path: path, Force: true}); err != nil {
		return false, fmt.Errorf("%w: %v", ErrWorktreeRemove, err)
	}
	return true, nil
}
