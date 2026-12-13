package workspace

import (
	"context"
	"fmt"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

// GitSetPathsStaged stages or unstages one path batch.
func (s *Service) GitSetPathsStaged(ctx context.Context, worktreeID string, targets []gitx.PathTarget, staged bool) (gitx.BatchResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.BatchResult{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.BatchResult{}, err
	}
	return handle.SetPathsStaged(ctx, targets, staged)
}

// GitDiscardPaths reverts one path batch against a status snapshot.
func (s *Service) GitDiscardPaths(ctx context.Context, worktreeID string, targets []gitx.PathTarget, expectedRevision string) (gitx.BatchResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.BatchResult{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.BatchResult{}, err
	}
	return handle.Discard(ctx, targets, expectedRevision)
}

// GitResolveConflict stages one conflicted path after the user resolved it.
func (s *Service) GitResolveConflict(ctx context.Context, worktreeID, path string) error {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return err
	}
	return handle.ResolveConflict(ctx, path)
}

// GitCommit creates a commit from the index.
func (s *Service) GitCommit(ctx context.Context, worktreeID, message string, opts gitx.CommitOptions) (gitx.CommitResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.CommitResult{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.CommitResult{}, err
	}
	return handle.Commit(ctx, message, opts)
}

// GitAmend rewrites the last commit; an empty message keeps the message.
func (s *Service) GitAmend(ctx context.Context, worktreeID, message string, opts gitx.AmendOptions) (gitx.CommitResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.CommitResult{}, err
	}
	handle, err := s.git.OpenWorktree(ctx, worktree.Path)
	if err != nil {
		return gitx.CommitResult{}, err
	}
	return handle.Amend(ctx, message, opts)
}

// GitRemotes lists configured remotes with credentials redacted.
func (s *Service) GitRemotes(ctx context.Context, worktreeID string) ([]gitx.Remote, error) {
	repository, err := s.gitRepository(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	remotes, err := repository.Remotes(ctx)
	if err != nil {
		return nil, err
	}
	redacted := make([]gitx.Remote, 0, len(remotes))
	for _, remote := range remotes {
		redacted = append(redacted, remote.Redacted())
	}
	return redacted, nil
}

// GitFetch fetches one remote, defaulting to origin or the first remote.
func (s *Service) GitFetch(ctx context.Context, worktreeID, remote string) error {
	repository, err := s.gitRepository(ctx, worktreeID)
	if err != nil {
		return err
	}
	remote, err = defaultRemote(ctx, repository, remote)
	if err != nil {
		return err
	}
	return repository.Fetch(ctx, gitx.FetchInput{Name: remote}, nil)
}

// GitPull pulls the current branch's upstream.
func (s *Service) GitPull(ctx context.Context, worktreeID string, rebase bool) (gitx.UpstreamResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.UpstreamResult{}, err
	}
	result, err := handle.Pull(ctx, gitx.PullOptions{Rebase: rebase})
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// GitPush pushes the current branch to its upstream.
func (s *Service) GitPush(ctx context.Context, worktreeID string) (gitx.UpstreamResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.UpstreamResult{}, err
	}
	return handle.Push(ctx, gitx.PushOptions{})
}

// GitPublish publishes the current branch and sets its upstream.
func (s *Service) GitPublish(ctx context.Context, worktreeID string) (gitx.UpstreamResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.UpstreamResult{}, err
	}
	return handle.Publish(ctx, gitx.PublishOptions{})
}

// GitPushTo pushes a local branch to a chosen remote branch.
func (s *Service) GitPushTo(ctx context.Context, worktreeID string, in gitx.PushToInput) (gitx.UpstreamResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.UpstreamResult{}, err
	}
	return handle.PushTo(ctx, in)
}

// GitMerge merges one ref into the worktree.
func (s *Service) GitMerge(ctx context.Context, worktreeID, ref string) (gitx.IntegrationResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.IntegrationResult{}, err
	}
	result, err := handle.Merge(ctx, ref)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// GitCherryPick applies one commit to the worktree.
func (s *Service) GitCherryPick(ctx context.Context, worktreeID, oid string) (gitx.IntegrationResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.IntegrationResult{}, err
	}
	result, err := handle.CherryPick(ctx, oid)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// GitRevert reverts one commit in the worktree.
func (s *Service) GitRevert(ctx context.Context, worktreeID, oid string) (gitx.IntegrationResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.IntegrationResult{}, err
	}
	result, err := handle.Revert(ctx, oid)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// GitReset moves HEAD to one commit.
func (s *Service) GitReset(ctx context.Context, worktreeID, oid, mode string) (gitx.ResetResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.ResetResult{}, err
	}
	resetMode, err := parseResetMode(mode)
	if err != nil {
		return gitx.ResetResult{}, err
	}
	result, err := handle.Reset(ctx, oid, resetMode)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// GitOperationState reports the worktree's in-progress operation.
func (s *Service) GitOperationState(ctx context.Context, worktreeID string) (gitx.OperationKind, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.OperationNone, err
	}
	return handle.OperationState(ctx)
}

// GitContinueOperation continues a merge/rebase/cherry-pick/revert.
func (s *Service) GitContinueOperation(ctx context.Context, worktreeID string) (gitx.IntegrationResult, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.IntegrationResult{}, err
	}
	result, err := handle.ContinueOperation(ctx)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// GitAbortOperation aborts a merge/rebase/cherry-pick/revert.
func (s *Service) GitAbortOperation(ctx context.Context, worktreeID string) (gitx.OperationKind, error) {
	handle, err := s.gitWorktree(ctx, worktreeID)
	if err != nil {
		return gitx.OperationNone, err
	}
	result, err := handle.AbortOperation(ctx)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

func (s *Service) gitWorktree(ctx context.Context, worktreeID string) (*gitx.Worktree, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	return s.git.OpenWorktree(ctx, worktree.Path)
}

func (s *Service) gitRepository(ctx context.Context, worktreeID string) (*gitx.Repository, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	return s.git.OpenRepository(ctx, worktree.Path)
}

func defaultRemote(ctx context.Context, repository *gitx.Repository, requested string) (string, error) {
	if strings.TrimSpace(requested) != "" {
		return requested, nil
	}
	remotes, err := repository.Remotes(ctx)
	if err != nil {
		return "", err
	}
	if len(remotes) == 0 {
		return "", gitx.ErrNoRemote
	}
	for _, remote := range remotes {
		if remote.Name == "origin" {
			return remote.Name, nil
		}
	}
	return remotes[0].Name, nil
}

func parseResetMode(mode string) (gitx.ResetMode, error) {
	switch mode {
	case "", "mixed":
		return gitx.ResetMixed, nil
	case "soft":
		return gitx.ResetSoft, nil
	case "hard":
		return gitx.ResetHard, nil
	default:
		return "", fmt.Errorf("%w: unknown reset mode %q", ErrInvalidRequest, mode)
	}
}
