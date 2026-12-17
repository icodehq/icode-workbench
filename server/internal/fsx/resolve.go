package fsx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

// ResolvedDirectory is one existing directory inside the workspace. Path is
// the canonical worktree-relative slash path (empty for the workspace root);
// Absolute is the canonical host directory path.
type ResolvedDirectory struct {
	Path     string
	Absolute string
}

// ResolveDirectory validates an existing worktree-relative directory and
// resolves contained symlinks to their canonical location. `.git` directories
// and paths that resolve outside the workspace are rejected.
func (w *Workspace) ResolveDirectory(ctx context.Context, path string) (ResolvedDirectory, error) {
	if err := w.check(); err != nil {
		return ResolvedDirectory{}, err
	}
	if err := ctx.Err(); err != nil {
		return ResolvedDirectory{}, err
	}
	rel, err := validatePath(path, true, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return ResolvedDirectory{}, err
	}
	if hasGitSegmentFold(rel) {
		return ResolvedDirectory{}, invalidPath(rel, ".git is not allowed")
	}
	info, err := w.root().Stat(rootName(rel))
	if err != nil {
		return ResolvedDirectory{}, pathErr("resolve", rel, err)
	}
	if !info.IsDir() {
		return ResolvedDirectory{}, &PathError{Op: "resolve", Path: rel, Err: ErrNotDir}
	}
	resolved, err := resolvedRelPath(w.Root(), rel)
	if err != nil {
		if errors.Is(err, ErrOutsideWorkspace) {
			return ResolvedDirectory{}, &PathError{Op: "resolve", Path: rel, Err: ErrOutsideWorkspace}
		}
		return ResolvedDirectory{}, pathErr("resolve", rel, err)
	}
	if hasGitSegmentFold(resolved) {
		return ResolvedDirectory{}, invalidPath(rel, ".git is not allowed")
	}
	absolute := w.Root()
	if resolved != "" {
		absolute = filepath.Join(w.Root(), filepath.FromSlash(resolved))
	}
	finalInfo, err := os.Stat(absolute)
	if err != nil {
		return ResolvedDirectory{}, pathErr("resolve", rel, err)
	}
	if !finalInfo.IsDir() {
		return ResolvedDirectory{}, &PathError{Op: "resolve", Path: rel, Err: ErrNotDir}
	}
	return ResolvedDirectory{Path: resolved, Absolute: absolute}, nil
}
