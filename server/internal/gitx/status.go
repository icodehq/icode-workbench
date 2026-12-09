package gitx

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// Status reads a porcelain v2 snapshot. Git is stopped via the stream handler
// as soon as the unique-path limit is reached.
func (w *Worktree) Status(ctx context.Context, opts StatusOptions) (Status, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = w.engine.opts.StatusLimit
	}
	parser := newStatusParser(limit)

	cmd := w.engine.cmd(ClassObserve, "status",
		"status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all")
	// A cold checkout on a network or Windows-mounted drive can spend well over
	// the read budget hashing tracked files. Status is bounded and side-effect
	// free, so give it the mutate budget instead of failing the review pane.
	cmd.timeout = w.engine.opts.MutateTimeout
	_, err := w.engine.runStream(ctx, w.dir, cmd, execx.StreamHandlers{Stdout: parser.Write})
	if err != nil && !errors.Is(err, errStatusLimit) {
		var cmdErr *CommandError
		if errors.As(err, &cmdErr) && cmdErr.Op == "status" {
			return Status{}, withSentinel(ErrNotRepository, err)
		}
		return Status{}, err
	}
	status := parser.finish()
	if opts.IncludeStats {
		w.attachStatusStats(ctx, &status)
	}
	return status, nil
}

// attachStatusStats enriches staged/unstaged entries with numstat counts. Stats
// are best effort; a failure leaves the entries unchanged.
func (w *Worktree) attachStatusStats(ctx context.Context, status *Status) {
	staged, stagedErr := w.statusNumstat(ctx, true)
	unstaged, unstagedErr := w.statusNumstat(ctx, false)
	for i := range status.Entries {
		entry := &status.Entries[i]
		var stats map[string]numstat
		switch entry.Area {
		case AreaStaged:
			if stagedErr != nil {
				continue
			}
			stats = staged
		case AreaUnstaged:
			if unstagedErr != nil {
				continue
			}
			stats = unstaged
		default:
			continue
		}
		if stat, ok := stats[entry.Path]; ok {
			entry.Additions = stat.additions
			entry.Deletions = stat.deletions
			entry.Binary = stat.binary
		}
	}
}

func (w *Worktree) statusNumstat(ctx context.Context, staged bool) (map[string]numstat, error) {
	args := []string{"diff"}
	if staged {
		args = append(args, "--cached")
	}
	args = append(args, "--numstat", "-z", "-M", "--")
	cmd := w.engine.cmd(ClassObserve, "status stats", args...)
	cmd.stdoutBudget = 8 << 20
	cmd.allowTruncated = true
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return nil, err
	}
	return parseNumstatZ(res.Stdout), nil
}

// numstat is one file's line statistics.
type numstat struct {
	additions *int
	deletions *int
	binary    bool
}

// parseNumstatZ parses `diff --numstat -z` output.
func parseNumstatZ(output string) map[string]numstat {
	result := make(map[string]numstat)
	fields := strings.Split(output, "\x00")
	for i := 0; i < len(fields); i++ {
		field := fields[i]
		if field == "" {
			continue
		}
		parts := strings.SplitN(field, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		stats := numstat{}
		if parts[0] == "-" || parts[1] == "-" {
			stats.binary = true
		} else {
			if additions, err := strconv.Atoi(parts[0]); err == nil {
				stats.additions = &additions
			}
			if deletions, err := strconv.Atoi(parts[1]); err == nil {
				stats.deletions = &deletions
			}
		}
		path := parts[2]
		if path == "" {
			// Rename: the empty path is followed by oldPath then newPath.
			if i+2 < len(fields) {
				path = fields[i+2]
				i += 2
			} else {
				continue
			}
		}
		result[path] = stats
	}
	return result
}
