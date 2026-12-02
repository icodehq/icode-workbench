package gitx

import "context"

// BlameLine is one line of blame output.
type BlameLine struct {
	Line       int
	OID        string
	Author     string
	AuthorTime int64
	Summary    string
	Committed  bool
}

// BlameResult is a bounded blame listing.
type BlameResult struct {
	Lines     []BlameLine
	Truncated bool
}

// Blame blames the working-tree version of a path.
func (w *Worktree) Blame(ctx context.Context, path string) (BlameResult, error) {
	return blameAt(ctx, w.engine, w.dir, "", path)
}

// Blame blames a path at a revision.
func (r *Repository) Blame(ctx context.Context, rev, path string) (BlameResult, error) {
	if err := validateRev(rev); err != nil {
		return BlameResult{}, err
	}
	return blameAt(ctx, r.engine, r.root, rev, path)
}

func blameAt(ctx context.Context, engine *Engine, dir, rev, path string) (BlameResult, error) {
	if err := validateRelativePath(path); err != nil {
		return BlameResult{}, err
	}
	args := []string{"blame", "--line-porcelain"}
	if rev != "" {
		args = append(args, rev)
	}
	args = append(args, "--", path)
	cmd := engine.cmd(ClassObserve, "blame", args...)
	cmd.stdoutBudget = 16 << 20
	cmd.allowTruncated = true
	res, err := engine.run(ctx, dir, cmd)
	if err != nil {
		return BlameResult{}, err
	}
	lines := parseBlamePorcelain(res.Stdout)
	truncated := res.Truncated
	if len(lines) > blameLineLimit {
		lines = lines[:blameLineLimit]
		truncated = true
	}
	return BlameResult{Lines: lines, Truncated: truncated}, nil
}
