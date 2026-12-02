package gitx

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
)

// HeadInfo describes a checkout's HEAD.
type HeadInfo struct {
	OID      string
	Branch   string // empty when detached
	Detached bool
	Unborn   bool
}

// OperationKind identifies an in-progress multi-step Git operation.
type OperationKind string

const (
	OperationNone       OperationKind = ""
	OperationMerge      OperationKind = "merge"
	OperationRebase     OperationKind = "rebase"
	OperationCherryPick OperationKind = "cherry-pick"
	OperationRevert     OperationKind = "revert"
	OperationBisect     OperationKind = "bisect"
)

// Worktree is one checkout: its own working tree, HEAD, and index.
type Worktree struct {
	engine *Engine
	repo   *Repository
	dir    string
	gitDir string
	queue  *keyedQueue
}

// Repository returns the shared repository handle.
func (w *Worktree) Repository() *Repository { return w.repo }

// Dir is the worktree top level.
func (w *Worktree) Dir() string { return w.dir }

// GitDir is the per-worktree git directory.
func (w *Worktree) GitDir() string { return w.gitDir }

// Head resolves HEAD, distinguishing unborn and detached states.
func (w *Worktree) Head(ctx context.Context) (HeadInfo, error) {
	var info HeadInfo
	verify, err := w.engine.run(ctx, w.dir,
		acceptsCodes(w.engine.cmd(ClassObserve, "rev-parse", "rev-parse", "--verify", "HEAD"), 1, 128))
	if err != nil {
		return info, err
	}
	if verify.ExitCode == 0 {
		info.OID = strings.TrimSpace(verify.Stdout)
	} else {
		info.Unborn = true
	}
	branch, detached, err := w.engine.currentBranch(ctx, w.dir)
	if err != nil {
		return info, err
	}
	info.Branch = branch
	info.Detached = detached
	return info, nil
}

// currentBranch returns the symbolic branch name, or detached=true when HEAD is
// not a symbolic ref. It works in unborn repositories, where
// `rev-parse --abbrev-ref HEAD` fails.
func (e *Engine) currentBranch(ctx context.Context, dir string) (branch string, detached bool, err error) {
	res, err := e.run(ctx, dir,
		acceptsCodes(e.cmd(ClassObserve, "symbolic-ref", "symbolic-ref", "--short", "-q", "HEAD"), 1))
	if err != nil {
		return "", false, err
	}
	if res.ExitCode == 0 {
		return strings.TrimSpace(res.Stdout), false, nil
	}
	res, err = e.run(ctx, dir,
		acceptsCodes(e.cmd(ClassObserve, "branch", "rev-parse", "--abbrev-ref", "HEAD"), 1, 128))
	if err != nil {
		return "", false, err
	}
	if res.ExitCode != 0 {
		return "", false, nil
	}
	name := strings.TrimSpace(res.Stdout)
	if name == "HEAD" {
		return "", true, nil
	}
	return name, false, nil
}

// Upstream returns the current branch's upstream ref, or ErrNoUpstream.
func (w *Worktree) Upstream(ctx context.Context) (string, error) {
	res, err := w.engine.run(ctx, w.dir,
		acceptsCodes(w.engine.cmd(ClassObserve, "upstream",
			"rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"), 1, 128))
	if err != nil {
		return "", err
	}
	if res.ExitCode != 0 {
		return "", ErrNoUpstream
	}
	upstream := strings.TrimSpace(res.Stdout)
	if upstream == "" {
		return "", ErrNoUpstream
	}
	return upstream, nil
}

// IsDirty reports whether the worktree or index has any changes.
func (w *Worktree) IsDirty(ctx context.Context) (bool, error) {
	cmd := w.engine.cmd(ClassObserve, "status", "status", "--porcelain")
	cmd.allowTruncated = true
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return false, err
	}
	if res.Truncated {
		return true, nil
	}
	return strings.TrimSpace(res.Stdout) != "", nil
}

var operationMarkers = []struct {
	name string
	kind OperationKind
}{
	{"MERGE_HEAD", OperationMerge},
	{"CHERRY_PICK_HEAD", OperationCherryPick},
	{"REVERT_HEAD", OperationRevert},
	{"rebase-merge", OperationRebase},
	{"rebase-apply", OperationRebase},
	{"BISECT_LOG", OperationBisect},
}

// OperationState reports an in-progress merge/rebase/cherry-pick/revert/bisect.
func (w *Worktree) OperationState(ctx context.Context) (OperationKind, error) {
	dirs := []string{w.gitDir}
	if w.repo.commonDir != "" && w.repo.commonDir != w.gitDir {
		dirs = append(dirs, w.repo.commonDir)
	}
	for _, marker := range operationMarkers {
		for _, dir := range dirs {
			if _, err := w.engine.opts.Host.Stat(filepath.Join(dir, marker.name)); err == nil {
				return marker.kind, nil
			}
		}
	}
	return OperationNone, nil
}

// Repository exposes the repository type used by Worktree.
type Repository struct {
	engine    *Engine
	commonDir string
	root      string
	bare      bool
	queue     *keyedQueue
}

// Root is the anchor path for repository-scoped commands: the primary worktree
// for a non-bare repository, or the common dir for a bare repository.
func (r *Repository) Root() string { return r.root }

// CommonDir is the shared Git directory.
func (r *Repository) CommonDir() string { return r.commonDir }

// Bare reports whether the repository has no worktree.
func (r *Repository) Bare() bool { return r.bare }

// PrimaryWorktree returns the first worktree path Git reports.
func (r *Repository) PrimaryWorktree(ctx context.Context) (string, error) {
	if r.bare {
		return "", fmt.Errorf("%w: bare repository", ErrBareRepository)
	}
	infos, err := r.Worktrees(ctx)
	if err != nil {
		return "", err
	}
	if len(infos) == 0 {
		return "", fmt.Errorf("%w: no worktrees", ErrWorktreeInconsistent)
	}
	return infos[0].Path, nil
}
