package gitx

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// Outcome is a per-path batch result.
type Outcome string

const (
	OutcomeApplied Outcome = "applied"
	OutcomeSkipped Outcome = "skipped"
	OutcomeFailed  Outcome = "failed"
)

// PathTarget is one path selected for a batch operation.
type PathTarget struct {
	Path       string
	OldPath    string
	Area       StatusArea
	Status     ChangeStatus
	Conflicted bool
}

// PathOutcome is the result for one target.
type PathOutcome struct {
	Path    string
	OldPath string
	Outcome Outcome
	Reason  string
}

// BatchResult summarizes a batch mutation.
type BatchResult struct {
	Outcomes []PathOutcome
	Applied  int
	Skipped  int
	Failed   int
}

const (
	chunkMaxChars = 24_000
	chunkMaxPaths = 500
	maxCommitLen  = 4_000
)

// SetPathsStaged stages or unstages targets, isolating failures per path.
func (w *Worktree) SetPathsStaged(ctx context.Context, targets []PathTarget, staged bool) (BatchResult, error) {
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return BatchResult{}, err
	}
	defer release()

	headRes, err := w.engine.run(ctx, w.dir,
		acceptsCodes(w.engine.cmd(ClassObserve, "unborn", "rev-parse", "--verify", "HEAD"), 1, 128))
	if err != nil {
		return BatchResult{}, err
	}
	unborn := headRes.ExitCode != 0

	outcomes := make([]PathOutcome, len(targets))
	accepted := make([]bool, len(targets))
	pathSet := make(map[string]struct{})
	var paths []string
	addPath := func(path string) {
		if _, seen := pathSet[path]; seen {
			return
		}
		pathSet[path] = struct{}{}
		paths = append(paths, path)
	}
	for i, target := range targets {
		if reason := validateTargetPath(target); reason != "" {
			outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped, Reason: reason}
			continue
		}
		if target.Conflicted || target.Area == AreaConflicted {
			outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped,
				Reason: "Resolve the conflict before staging or unstaging it."}
			continue
		}
		if staged {
			if target.Area == AreaStaged {
				outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped, Reason: "Already staged."}
				continue
			}
		} else if target.Area != AreaStaged {
			outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped, Reason: "Nothing is staged for this path."}
			continue
		}
		accepted[i] = true
		addPath(target.Path)
		if target.OldPath != "" {
			addPath(target.OldPath)
		}
	}

	build := func(chunk []string) command {
		if staged {
			return w.engine.cmd(ClassMutate, "stage", append([]string{"add", "-A", "--"}, chunk...)...)
		}
		if unborn {
			return w.engine.cmd(ClassMutate, "unstage", append([]string{"rm", "--cached", "-r", "--force", "--"}, chunk...)...)
		}
		return w.engine.cmd(ClassMutate, "unstage", append([]string{"reset", "-q", "HEAD", "--"}, chunk...)...)
	}
	results := w.executePathChunks(ctx, paths, build)

	for i, target := range targets {
		if !accepted[i] {
			continue
		}
		reason := firstFailure(results, target.Path, target.OldPath)
		outcome := OutcomeApplied
		if reason != "" {
			outcome = OutcomeFailed
		}
		outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: outcome, Reason: reason}
	}
	return summarize(outcomes), nil
}

// Discard reverts the selected paths, refusing stale snapshots.
func (w *Worktree) Discard(ctx context.Context, targets []PathTarget, expectedRevision string) (BatchResult, error) {
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return BatchResult{}, err
	}
	defer release()

	status, err := w.Status(ctx, StatusOptions{})
	if err != nil {
		return BatchResult{}, err
	}
	if expectedRevision != "" && status.Revision != expectedRevision {
		return BatchResult{}, ErrStaleStatus
	}

	outcomes := make([]PathOutcome, len(targets))
	accepted := make([]bool, len(targets))
	stagedPaths := make(map[string]struct{})
	unstagedPaths := make(map[string]struct{})
	addedPaths := make(map[string]struct{})
	untrackedPaths := make(map[string]struct{})
	add := func(set map[string]struct{}, path string) { set[path] = struct{}{} }

	for i, target := range targets {
		if reason := validateTargetPath(target); reason != "" {
			outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped, Reason: reason}
			continue
		}
		if target.Conflicted || target.Area == AreaConflicted {
			outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped,
				Reason: "Resolve the conflict before discarding it."}
			continue
		}
		accepted[i] = true
		switch target.Area {
		case AreaStaged, AreaBoth:
			if target.Area == AreaStaged && target.Status == ChangeAdded {
				add(addedPaths, target.Path)
			} else {
				add(stagedPaths, target.Path)
				if target.OldPath != "" {
					add(stagedPaths, target.OldPath)
				}
			}
		case AreaUnstaged:
			add(unstagedPaths, target.Path)
		case AreaUntracked:
			add(untrackedPaths, target.Path)
		default:
			accepted[i] = false
			outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: OutcomeSkipped,
				Reason: "This path cannot be discarded."}
		}
	}

	stagedResults := w.executePathChunks(ctx, mapKeys(stagedPaths), func(chunk []string) command {
		return w.engine.cmd(ClassMutate, "discard staged", append([]string{"restore", "--staged", "--worktree", "--"}, chunk...)...)
	})
	unstagedResults := w.executePathChunks(ctx, mapKeys(unstagedPaths), func(chunk []string) command {
		return w.engine.cmd(ClassMutate, "discard unstaged", append([]string{"restore", "--worktree", "--"}, chunk...)...)
	})
	addedRmResults := w.executePathChunks(ctx, mapKeys(addedPaths), func(chunk []string) command {
		return w.engine.cmd(ClassMutate, "discard added", append([]string{"rm", "--cached", "--force", "--"}, chunk...)...)
	})
	addedCleanResults := w.executePathChunks(ctx, mapKeys(addedPaths), func(chunk []string) command {
		return w.engine.cmd(ClassMutate, "discard added clean", append([]string{"clean", "-f", "--"}, chunk...)...)
	})
	untrackedResults := w.executePathChunks(ctx, mapKeys(untrackedPaths), func(chunk []string) command {
		return w.engine.cmd(ClassMutate, "discard untracked", append([]string{"clean", "-f", "--"}, chunk...)...)
	})

	for i, target := range targets {
		if !accepted[i] {
			continue
		}
		var reason string
		switch target.Area {
		case AreaStaged, AreaBoth:
			if target.Area == AreaStaged && target.Status == ChangeAdded {
				reason = firstFailure(addedRmResults, target.Path)
				if reason == "" {
					reason = firstFailure(addedCleanResults, target.Path)
				}
			} else {
				reason = firstFailure(stagedResults, target.Path, target.OldPath)
			}
		case AreaUnstaged:
			reason = firstFailure(unstagedResults, target.Path)
		case AreaUntracked:
			reason = firstFailure(untrackedResults, target.Path)
		}
		outcome := OutcomeApplied
		if reason != "" {
			outcome = OutcomeFailed
		}
		outcomes[i] = PathOutcome{Path: target.Path, OldPath: target.OldPath, Outcome: outcome, Reason: reason}
	}
	return summarize(outcomes), nil
}

func validateTargetPath(target PathTarget) string {
	if err := validateRelativePath(target.Path); err != nil {
		return "That path is not inside this worktree."
	}
	if target.OldPath != "" {
		if err := validateRelativePath(target.OldPath); err != nil {
			return "That path is not inside this worktree."
		}
	}
	return ""
}

// executePathChunks runs a command per chunk, bisecting failures to isolate
// bad paths. It returns path -> failure reason ("" means success).
func (w *Worktree) executePathChunks(ctx context.Context, paths []string, build func([]string) command) map[string]string {
	results := make(map[string]string, len(paths))
	var runChunk func(chunk []string)
	runChunk = func(chunk []string) {
		if len(chunk) == 0 {
			return
		}
		if err := ctx.Err(); err != nil {
			for _, path := range chunk {
				results[path] = err.Error()
			}
			return
		}
		_, err := w.engine.run(ctx, w.dir, build(chunk))
		if err == nil {
			for _, path := range chunk {
				results[path] = ""
			}
			return
		}
		if len(chunk) == 1 {
			results[chunk[0]] = commandFailureReason(err)
			return
		}
		mid := len(chunk) / 2
		runChunk(chunk[:mid])
		runChunk(chunk[mid:])
	}
	for _, chunk := range chunkPaths(paths, chunkMaxChars, chunkMaxPaths) {
		runChunk(chunk)
	}
	return results
}

func commandFailureReason(err error) string {
	var cmdErr *CommandError
	if errors.As(err, &cmdErr) {
		if cmdErr.Stderr != "" {
			return cmdErr.Stderr
		}
		return fmt.Sprintf("Git exited %d.", cmdErr.ExitCode)
	}
	return err.Error()
}

func firstFailure(results map[string]string, paths ...string) string {
	for _, path := range paths {
		if path == "" {
			continue
		}
		if reason, ok := results[path]; ok && reason != "" {
			return reason
		}
	}
	return ""
}

func chunkPaths(paths []string, maxChars, maxCount int) [][]string {
	if len(paths) == 0 {
		return nil
	}
	var chunks [][]string
	current := make([]string, 0, maxCount)
	currentChars := 0
	flush := func() {
		if len(current) > 0 {
			chunks = append(chunks, current)
			current = make([]string, 0, maxCount)
			currentChars = 0
		}
	}
	for _, path := range paths {
		cost := len(path) + 1
		if len(current) > 0 && (len(current) >= maxCount || currentChars+cost > maxChars) {
			flush()
		}
		current = append(current, path)
		currentChars += cost
	}
	flush()
	return chunks
}

func mapKeys(set map[string]struct{}) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func summarize(outcomes []PathOutcome) BatchResult {
	result := BatchResult{Outcomes: outcomes}
	for _, outcome := range outcomes {
		switch outcome.Outcome {
		case OutcomeApplied:
			result.Applied++
		case OutcomeSkipped:
			result.Skipped++
		case OutcomeFailed:
			result.Failed++
		}
	}
	return result
}

// ApplyPatchInput applies one hunk patch to one file.
type ApplyPatchInput struct {
	Path    string
	Patch   string
	Cached  bool
	Reverse bool
}

// ApplyPatch applies a validated single-file patch.
func (w *Worktree) ApplyPatch(ctx context.Context, in ApplyPatchInput) error {
	if err := validateRelativePath(in.Path); err != nil {
		return err
	}
	if err := validateSingleFilePatch(in.Patch, in.Path, w.engine.opts.PatchBudget); err != nil {
		return err
	}
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return err
	}
	defer release()

	args := []string{"apply"}
	if in.Cached {
		args = append(args, "--cached")
	}
	if in.Reverse {
		args = append(args, "--reverse")
	}
	args = append(args, "--recount", "--whitespace=nowarn", "--include="+in.Path, "-")
	cmd := w.engine.cmd(ClassMutate, "apply", args...)
	cmd.stdin = []byte(ensureTrailingNewline(in.Patch))
	_, err = w.engine.run(ctx, w.dir, cmd)
	return err
}

func ensureTrailingNewline(text string) string {
	if strings.HasSuffix(text, "\n") {
		return text
	}
	return text + "\n"
}

// validateSingleFilePatch is the security boundary for hunk application.
func validateSingleFilePatch(patch, path string, budget int64) error {
	if patch == "" {
		return fmt.Errorf("%w: patch is empty", ErrInvalidArgument)
	}
	if int64(len(patch)) > budget {
		return fmt.Errorf("%w: patch exceeds the size limit", ErrInvalidArgument)
	}
	if strings.IndexByte(patch, 0) >= 0 {
		return fmt.Errorf("%w: patch contains NUL", ErrInvalidArgument)
	}
	diffLines, hunkLines := 0, 0
	for _, line := range strings.Split(patch, "\n") {
		switch {
		case strings.HasPrefix(line, "diff --git "):
			diffLines++
		case strings.HasPrefix(line, "@@"):
			hunkLines++
		case strings.HasPrefix(line, "old mode "),
			strings.HasPrefix(line, "new mode "),
			strings.HasPrefix(line, "rename from "),
			strings.HasPrefix(line, "rename to "),
			strings.HasPrefix(line, "copy from "),
			strings.HasPrefix(line, "copy to "),
			strings.HasPrefix(line, "GIT binary patch"),
			strings.HasPrefix(line, "Binary files "),
			strings.HasPrefix(line, "Subproject commit "):
			return fmt.Errorf("%w: patch contains unsupported content", ErrInvalidArgument)
		}
	}
	if diffLines != 1 {
		return fmt.Errorf("%w: patch must target exactly one file", ErrInvalidArgument)
	}
	if hunkLines != 1 {
		return fmt.Errorf("%w: patch must contain exactly one hunk", ErrInvalidArgument)
	}
	if !strings.Contains(patch, "diff --git a/"+path+" b/"+path) {
		return fmt.Errorf("%w: patch header does not match the path", ErrInvalidArgument)
	}
	if strings.Contains(patch, "\n--- \"") || strings.Contains(patch, "\n+++ \"") {
		return fmt.Errorf("%w: quoted patch paths are not supported", ErrInvalidArgument)
	}
	return nil
}

// CommitOptions controls a commit.
type CommitOptions struct {
	All        bool
	SignOff    bool
	Sign       bool
	AllowEmpty bool
	NoVerify   bool
}

// CommitResult is the new commit.
type CommitResult struct {
	OID      string
	ShortOID string
	Subject  string
	Files    int
}

// Commit creates a commit from the index (or all tracked changes with All).
func (w *Worktree) Commit(ctx context.Context, message string, opts CommitOptions) (CommitResult, error) {
	message = strings.TrimSpace(message)
	if message == "" {
		return CommitResult{}, fmt.Errorf("%w: a commit message is required", ErrInvalidArgument)
	}
	if len(message) > maxCommitLen {
		return CommitResult{}, fmt.Errorf("%w: commit message exceeds %d characters", ErrInvalidArgument, maxCommitLen)
	}
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return CommitResult{}, err
	}
	defer release()

	stagedOut, err := w.engine.runText(ctx, w.dir,
		w.engine.cmd(ClassObserve, "staged files", "diff", "--cached", "--name-only"))
	if err != nil {
		return CommitResult{}, err
	}
	stagedCount := countNonEmptyLines(stagedOut)
	if stagedCount == 0 && !opts.All && !opts.AllowEmpty {
		return CommitResult{}, ErrNothingToCommit
	}
	if opts.All {
		allOut, allErr := w.engine.runText(ctx, w.dir,
			w.engine.cmd(ClassObserve, "dirty files", "diff", "--name-only"))
		if allErr != nil {
			return CommitResult{}, allErr
		}
		if stagedCount == 0 && countNonEmptyLines(allOut) == 0 && !opts.AllowEmpty {
			return CommitResult{}, ErrNothingToCommit
		}
	}

	args := []string{"commit"}
	if opts.All {
		args = append(args, "-a")
	}
	if opts.SignOff {
		args = append(args, "--signoff")
	}
	if opts.Sign {
		args = append(args, "-S")
	}
	if opts.AllowEmpty {
		args = append(args, "--allow-empty")
	}
	if opts.NoVerify {
		args = append(args, "--no-verify")
	}
	args = append(args, "-m", message)
	if _, err := w.engine.run(ctx, w.dir, w.engine.cmd(ClassMutate, "commit", args...)); err != nil {
		return CommitResult{}, err
	}
	return w.commitResult(ctx, stagedCount)
}

// AmendOptions controls an amend.
type AmendOptions struct {
	Sign bool
}

// Amend rewrites the last commit; an empty message means --no-edit.
func (w *Worktree) Amend(ctx context.Context, message string, opts AmendOptions) (CommitResult, error) {
	message = strings.TrimSpace(message)
	if len(message) > maxCommitLen {
		return CommitResult{}, fmt.Errorf("%w: commit message exceeds %d characters", ErrInvalidArgument, maxCommitLen)
	}
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return CommitResult{}, err
	}
	defer release()

	headRes, err := w.engine.run(ctx, w.dir,
		acceptsCodes(w.engine.cmd(ClassObserve, "head", "rev-parse", "--verify", "HEAD"), 1, 128))
	if err != nil {
		return CommitResult{}, err
	}
	if headRes.ExitCode != 0 {
		return CommitResult{}, fmt.Errorf("%w: this worktree has no commit to amend", ErrNothingToCommit)
	}
	args := []string{"commit", "--amend"}
	if opts.Sign {
		args = append(args, "-S")
	}
	if message != "" {
		args = append(args, "-m", message)
	} else {
		args = append(args, "--no-edit")
	}
	if _, err := w.engine.run(ctx, w.dir, w.engine.cmd(ClassMutate, "amend", args...)); err != nil {
		return CommitResult{}, err
	}
	return w.commitResult(ctx, 0)
}

func (w *Worktree) commitResult(ctx context.Context, files int) (CommitResult, error) {
	oid, err := w.engine.runText(ctx, w.dir, w.engine.cmd(ClassObserve, "head", "rev-parse", "HEAD"))
	if err != nil {
		return CommitResult{}, err
	}
	subject, err := w.engine.runText(ctx, w.dir,
		w.engine.cmd(ClassObserve, "subject", "log", "-1", "--pretty=%s"))
	if err != nil {
		return CommitResult{}, err
	}
	short := oid
	if len(short) > 7 {
		short = short[:7]
	}
	return CommitResult{OID: oid, ShortOID: short, Subject: subject, Files: files}, nil
}

// ResolveConflict stages a conflicted path after the user resolved it.
func (w *Worktree) ResolveConflict(ctx context.Context, path string) error {
	if err := validateRelativePath(path); err != nil {
		return err
	}
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return err
	}
	defer release()

	status, err := w.Status(ctx, StatusOptions{})
	if err != nil {
		return err
	}
	conflicted := false
	for _, entry := range status.Entries {
		if entry.Path == path && entry.Area == AreaConflicted {
			conflicted = true
			break
		}
	}
	if !conflicted {
		return fmt.Errorf("%w: %s is not conflicted", ErrNotFound, path)
	}
	_, err = w.engine.run(ctx, w.dir, w.engine.cmd(ClassMutate, "resolve", "add", "--", path))
	return err
}
