package gitx

import (
	"context"
	"fmt"
	"strings"
)

// EmptyTreeOID is Git's canonical empty tree.
const EmptyTreeOID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

// DiffScope selects the working-tree projection to diff.
type DiffScope string

const (
	DiffStaged     DiffScope = "staged"
	DiffUnstaged   DiffScope = "unstaged"
	DiffUntracked  DiffScope = "untracked"
	DiffConflicted DiffScope = "conflict"
)

// DiffInput identifies one file diff.
type DiffInput struct {
	Path    string
	OldPath string
	Scope   DiffScope
}

// Diff is a bounded unified patch.
type Diff struct {
	Patch     string
	Truncated bool
	Binary    bool
	Additions *int
	Deletions *int
}

// RevisionDiffInput compares one path between two revisions.
type RevisionDiffInput struct {
	From    string
	To      string
	Path    string
	OldPath string
}

// Diff reads one file's working-tree diff.
func (w *Worktree) Diff(ctx context.Context, in DiffInput) (Diff, error) {
	if err := validateRelativePath(in.Path); err != nil {
		return Diff{}, err
	}
	paths := []string{in.Path}
	if in.OldPath != "" {
		if err := validateRelativePath(in.OldPath); err != nil {
			return Diff{}, err
		}
		paths = []string{in.OldPath, in.Path}
	}

	var cmd command
	switch in.Scope {
	case DiffUntracked:
		args := []string{"diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", "/dev/null", in.Path}
		cmd = w.engine.cmd(ClassObserve, "diff", args...)
		cmd = acceptsCodes(cmd, 1)
	case DiffStaged:
		args := append([]string{"diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--"}, paths...)
		cmd = w.engine.cmd(ClassObserve, "diff", args...)
	case DiffConflicted:
		args := append([]string{"diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--"}, paths...)
		cmd = w.engine.cmd(ClassObserve, "diff", args...)
	case DiffUnstaged, "":
		args := append([]string{"diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--"}, paths...)
		cmd = w.engine.cmd(ClassObserve, "diff", args...)
	default:
		return Diff{}, fmt.Errorf("%w: unknown diff scope %q", ErrInvalidArgument, in.Scope)
	}
	cmd.stdoutBudget = w.engine.opts.PatchBudget
	cmd.allowTruncated = true
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return Diff{}, err
	}
	return Diff{
		Patch:     res.Stdout,
		Truncated: res.Truncated,
	}, nil
}

// StagedDiff returns the whole index diff (used for commit messages).
func (w *Worktree) StagedDiff(ctx context.Context) (Diff, error) {
	cmd := w.engine.cmd(ClassObserve, "staged diff",
		"diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--")
	cmd.stdoutBudget = w.engine.opts.PatchBudget
	cmd.allowTruncated = true
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return Diff{}, err
	}
	return Diff{Patch: res.Stdout, Truncated: res.Truncated}, nil
}

// RevisionFileDiff compares one file between two revisions.
func (r *Repository) RevisionFileDiff(ctx context.Context, in RevisionDiffInput) (Diff, error) {
	if err := validateRelativePath(in.Path); err != nil {
		return Diff{}, err
	}
	paths := []string{in.Path}
	if in.OldPath != "" && in.OldPath != in.Path {
		if err := validateRelativePath(in.OldPath); err != nil {
			return Diff{}, err
		}
		paths = []string{in.OldPath, in.Path}
	}
	from, err := r.resolveRevisionOrEmptyTree(ctx, in.From)
	if err != nil {
		return Diff{}, err
	}
	to, err := r.resolveRevisionOrEmptyTree(ctx, in.To)
	if err != nil {
		return Diff{}, err
	}
	args := append([]string{"diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--unified=3", from, to, "--"}, paths...)
	cmd := r.engine.cmd(ClassObserve, "revision diff", args...)
	cmd.stdoutBudget = r.engine.opts.PatchBudget
	cmd.allowTruncated = true
	res, err := r.engine.run(ctx, r.root, cmd)
	if err != nil {
		return Diff{}, err
	}
	diff := Diff{Patch: res.Stdout, Truncated: res.Truncated}
	diff.Binary = isBinaryPatch(res.Stdout)
	diff.Additions, diff.Deletions = countPatchLines(res.Stdout)
	return diff, nil
}

func (r *Repository) resolveRevisionOrEmptyTree(ctx context.Context, rev string) (string, error) {
	if rev == EmptyTreeOID {
		return rev, nil
	}
	return r.ResolveCommit(ctx, rev)
}

func isBinaryPatch(patch string) bool {
	return strings.Contains(patch, "Binary files ") || strings.Contains(patch, "GIT binary patch")
}

// countPatchLines counts added/removed lines inside hunks only.
func countPatchLines(patch string) (*int, *int) {
	additions, deletions := 0, 0
	inHunk := false
	for _, line := range strings.Split(patch, "\n") {
		if strings.HasPrefix(line, "@@") {
			inHunk = true
			continue
		}
		if !inHunk {
			continue
		}
		if strings.HasPrefix(line, `\`) {
			continue
		}
		switch {
		case strings.HasPrefix(line, "+"):
			additions++
		case strings.HasPrefix(line, "-"):
			deletions++
		}
	}
	return &additions, &deletions
}
