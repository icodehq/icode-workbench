package workspace

import (
	"errors"
	"fmt"
)

var (
	ErrInvalidRequest         = errors.New("workspace: invalid request")
	ErrPathNotFound           = errors.New("workspace: path not found")
	ErrNotDirectory           = errors.New("workspace: path is not a directory")
	ErrRepoNotFound           = errors.New("workspace: repository not found")
	ErrRepoExists             = errors.New("workspace: repository already exists")
	ErrRepoNotGit             = errors.New("workspace: path is not a git repository")
	ErrRepoBare               = errors.New("workspace: bare repositories are not supported")
	ErrRepoEmpty              = errors.New("workspace: repository has no commits")
	ErrRepoDetached           = errors.New("workspace: repository HEAD is detached")
	ErrRepoNotPrimary         = errors.New("workspace: path is not the primary checkout")
	ErrRepoUnavailable        = errors.New("workspace: repository is unavailable")
	ErrRepoNotReady           = errors.New("workspace: repository preparation is not complete")
	ErrRepoHasSessions        = errors.New("workspace: repository still has sessions")
	ErrGitUnavailable         = errors.New("workspace: git is unavailable")
	ErrGitInitFailed          = errors.New("workspace: git init failed")
	ErrGitCommitFailed        = errors.New("workspace: initial commit failed")
	ErrGitIdentityMissing     = errors.New("workspace: git author identity is missing")
	ErrCloneAuthRequired      = errors.New("workspace: clone authentication is required")
	ErrCloneNetwork           = errors.New("workspace: clone network failure")
	ErrCloneDestinationExists = errors.New("workspace: clone destination exists")
	ErrCloneInvalidName       = errors.New("workspace: invalid clone name")
	ErrCredentialExpired      = errors.New("workspace: clone credential expired")
	ErrSSHUnavailable         = errors.New("workspace: ssh is unavailable")
	ErrSSHHostKeyUnknown      = errors.New("workspace: ssh host key is unknown")
	ErrSSHTrustFailed         = errors.New("workspace: ssh host key trust failed")
	ErrBranchNotFound         = errors.New("workspace: branch not found")
	ErrBranchExists           = errors.New("workspace: branch already exists")
	ErrWorktreeNotFound       = errors.New("workspace: worktree not found")
	ErrWorktreeNotReady       = errors.New("workspace: worktree is not ready")
	ErrWorktreeMissing        = errors.New("workspace: worktree path is missing")
	ErrWorktreeInconsistent   = errors.New("workspace: worktree is inconsistent")
	ErrWorktreeLocked         = errors.New("workspace: worktree is locked")
	ErrWorktreePrimary        = errors.New("workspace: primary worktree cannot be removed")
	ErrWorktreeHasSessions    = errors.New("workspace: worktree has sessions")
	ErrWorktreeRemove         = errors.New("workspace: worktree removal failed")
	ErrWorktreeNotMerged      = errors.New("workspace: worktree branch is not merged")
	ErrWorktreeDirty          = errors.New("workspace: worktree has uncommitted changes")
	ErrWorktreeInUse          = errors.New("workspace: worktree has active sessions")
	ErrFileTooLarge           = errors.New("workspace: file is too large")
	ErrUnsupportedImage       = errors.New("workspace: unsupported image type")
)

func repoNotFound(id string) error {
	return notFound(ErrRepoNotFound, "repository", id)
}

func worktreeNotFound(id string) error {
	return notFound(ErrWorktreeNotFound, "worktree", id)
}

func notFound(sentinel error, kind, id string) error {
	if id == "" {
		return fmt.Errorf("%w: %s", sentinel, kind)
	}
	return fmt.Errorf("%w: %s %s", sentinel, kind, id)
}
