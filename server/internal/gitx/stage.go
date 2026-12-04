package gitx

import (
	"context"
	"strings"
)

// StageAll stages every change in the worktree. Exclusions use Git glob
// pathspecs, so dependency directories are not walked by `git add`. The
// command overrides the engine-wide GIT_LITERAL_PATHSPECS=1, which would
// otherwise treat the pathspec magic as literal text.
func (w *Worktree) StageAll(ctx context.Context, excludePatterns []string) (int, error) {
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return 0, err
	}
	defer release()

	args := []string{"add", "-A", "--", "."}
	for _, pattern := range excludePatterns {
		clean := strings.TrimSuffix(strings.TrimSpace(pattern), "/")
		if clean == "" {
			continue
		}
		args = append(args, ":(exclude,glob)**/"+clean+"/**")
	}
	cmd := w.engine.cmd(ClassMutate, "stage all", args...)
	cmd.env = map[string]string{"GIT_LITERAL_PATHSPECS": "0"}
	if _, err := w.engine.run(ctx, w.dir, cmd); err != nil {
		return 0, err
	}
	out, err := w.engine.runText(ctx, w.dir,
		w.engine.cmd(ClassObserve, "staged files", "diff", "--cached", "--name-only", "-z"))
	if err != nil {
		return 0, err
	}
	return strings.Count(out, "\x00"), nil
}
