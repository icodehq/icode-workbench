package workspace

import (
	"context"
	"fmt"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

// GitDiff reads one path's bounded patch for a diff scope.
func (s *Service) GitDiff(ctx context.Context, worktreeID, path string, scope gitx.DiffScope) (gitx.Diff, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.Diff{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.Diff{}, err
	}
	return handle.Diff(ctx, gitx.DiffInput{Path: path, Scope: scope})
}

// GitFileAtRevision reads one file from a revision (HEAD by default).
func (s *Service) GitFileAtRevision(ctx context.Context, worktreeID, rev, path string) (gitx.FileContent, error) {
	if rev == "" {
		rev = "HEAD"
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.FileContent{}, err
	}
	repository, err := s.git.OpenRepository(ctx, worktree.Path)
	if err != nil {
		return gitx.FileContent{}, err
	}
	return repository.FileAtRevision(ctx, rev, path)
}

// GitApplyPatch applies one validated single-file patch. mode is stage,
// unstage, or discard.
func (s *Service) GitApplyPatch(ctx context.Context, worktreeID, path, patch, mode string) error {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return err
	}
	input := gitx.ApplyPatchInput{Path: path, Patch: patch}
	switch mode {
	case "stage":
		input.Cached = true
	case "unstage":
		input.Cached = true
		input.Reverse = true
	case "discard":
		input.Reverse = true
	default:
		return fmt.Errorf("%w: unknown patch mode %q", ErrInvalidRequest, mode)
	}
	return handle.ApplyPatch(ctx, input)
}

// GitBlame returns the working-tree blame for one path.
func (s *Service) GitBlame(ctx context.Context, worktreeID, path string) (gitx.BlameResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.BlameResult{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.BlameResult{}, err
	}
	return handle.Blame(ctx, path)
}

// GitLog reads one page of worktree history.
func (s *Service) GitLog(ctx context.Context, worktreeID string, opts gitx.LogOptions) (gitx.LogPage, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.LogPage{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.LogPage{}, err
	}
	return handle.Log(ctx, opts)
}

// GitCommitDetail reads one commit's metadata and changed files. An empty
// parent uses the first parent, or the empty tree for a root commit.
func (s *Service) GitCommitDetail(ctx context.Context, worktreeID, oid, parent string) (gitx.CommitDetail, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.CommitDetail{}, err
	}
	repository, err := s.git.OpenRepository(ctx, worktree.Path)
	if err != nil {
		return gitx.CommitDetail{}, err
	}
	return repository.CommitDetailWithParent(ctx, oid, parent)
}

// GitRevisionFileDiff compares one path between two revisions.
func (s *Service) GitRevisionFileDiff(ctx context.Context, worktreeID string, in gitx.RevisionDiffInput) (gitx.Diff, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.Diff{}, err
	}
	repository, err := s.git.OpenRepository(ctx, worktree.Path)
	if err != nil {
		return gitx.Diff{}, err
	}
	return repository.RevisionFileDiff(ctx, in)
}

// GitStatus reads one worktree's read-only status snapshot.
func (s *Service) GitStatus(ctx context.Context, worktreeID string, includeStats bool) (gitx.Status, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.Status{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.Status{}, err
	}
	return handle.Status(ctx, gitx.StatusOptions{IncludeStats: includeStats})
}

// GitCheckIgnore returns the subset of paths Git reports as ignored.
func (s *Service) GitCheckIgnore(ctx context.Context, worktreeID string, paths []string) ([]string, error) {
	if len(paths) > maxFileMutations {
		return nil, fmt.Errorf("%w: too many paths", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	for _, path := range paths {
		if _, err := cleanFileRelPath(path); err != nil {
			return nil, err
		}
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return nil, err
	}
	return handle.CheckIgnore(ctx, paths)
}
