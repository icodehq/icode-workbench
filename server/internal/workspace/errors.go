package workspace

import (
	"errors"
	"fmt"
)

var (
	ErrInvalidRequest       = errors.New("workspace: invalid request")
	ErrRepoNotFound         = errors.New("workspace: repository not found")
	ErrRepoExists           = errors.New("workspace: repository already exists")
	ErrRepoNotGit           = errors.New("workspace: path is not a git repository")
	ErrRepoBare             = errors.New("workspace: bare repositories are not supported")
	ErrRepoEmpty            = errors.New("workspace: repository has no commits")
	ErrRepoDetached         = errors.New("workspace: repository HEAD is detached")
	ErrRepoNotPrimary       = errors.New("workspace: path is not the primary checkout")
	ErrRepoUnavailable      = errors.New("workspace: repository is unavailable")
	ErrGitUnavailable       = errors.New("workspace: git is unavailable")
	ErrBranchNotFound       = errors.New("workspace: branch not found")
	ErrBranchExists         = errors.New("workspace: branch already exists")
	ErrWorktreeNotFound     = errors.New("workspace: worktree not found")
	ErrWorktreeNotReady     = errors.New("workspace: worktree is not ready")
	ErrWorktreeMissing      = errors.New("workspace: worktree path is missing")
	ErrWorktreeInconsistent = errors.New("workspace: worktree is inconsistent")
	ErrWorktreeLocked       = errors.New("workspace: worktree is locked")
	ErrWorktreePrimary      = errors.New("workspace: primary worktree cannot be removed")
	ErrWorktreeHasSessions  = errors.New("workspace: worktree has sessions")
	ErrWorktreeRemove       = errors.New("workspace: worktree removal failed")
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
