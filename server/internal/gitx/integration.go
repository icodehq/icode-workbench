package gitx

import (
	"context"
	"fmt"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// IntegrationResult is the outcome of merge/cherry-pick/revert/continue.
// Conflict is a normal outcome: the operation marker remains for
// ContinueOperation or AbortOperation.
type IntegrationResult struct {
	Conflict bool
	Files    []string
	HeadOID  string
}

// ResetMode selects a reset flavor.
type ResetMode string

const (
	ResetSoft  ResetMode = "soft"
	ResetMixed ResetMode = "mixed"
	ResetHard  ResetMode = "hard"
)

// ResetResult is the new HEAD after a reset.
type ResetResult struct {
	OID    string
	Branch string
}

// Merge merges a commit into this checkout.
func (w *Worktree) Merge(ctx context.Context, oid string) (IntegrationResult, error) {
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return IntegrationResult{}, err
	}
	defer release()

	target, err := w.repo.ResolveCommit(ctx, oid)
	if err != nil {
		return IntegrationResult{}, err
	}
	if ancestor, ancestorErr := w.repo.IsAncestor(ctx, target, "HEAD"); ancestorErr == nil && ancestor {
		return w.integrationResult(ctx)
	}
	cmd := w.engine.cmd(ClassIntegration, "merge", "-c", "core.editor=true", "merge", "--no-edit", target)
	res, err := w.engine.run(ctx, w.dir, acceptsCodes(cmd, 1))
	if err != nil {
		return IntegrationResult{}, err
	}
	if res.ExitCode == 0 {
		return w.integrationResult(ctx)
	}
	return w.conflictOrError(ctx, cmd, res)
}

// MergeFastForward fast-forwards this checkout to oid.
func (w *Worktree) MergeFastForward(ctx context.Context, oid string) error {
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return err
	}
	defer release()

	target, err := w.repo.ResolveCommit(ctx, oid)
	if err != nil {
		return err
	}
	cmd := w.engine.cmd(ClassIntegration, "merge fast-forward", "merge", "--ff-only", target)
	if _, err := w.engine.run(ctx, w.dir, cmd); err != nil {
		if ancestor, ancestorErr := w.repo.IsAncestor(ctx, target, "HEAD"); ancestorErr == nil && !ancestor {
			return withSentinel(ErrNonFastForward, err)
		}
		return err
	}
	return nil
}

// CherryPick applies a commit onto this checkout.
func (w *Worktree) CherryPick(ctx context.Context, oid string) (IntegrationResult, error) {
	return w.pick(ctx, "cherry-pick", oid)
}

// Revert creates a commit that reverts oid.
func (w *Worktree) Revert(ctx context.Context, oid string) (IntegrationResult, error) {
	return w.pick(ctx, "revert", oid)
}

func (w *Worktree) pick(ctx context.Context, op, oid string) (IntegrationResult, error) {
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return IntegrationResult{}, err
	}
	defer release()

	target, err := w.repo.ResolveCommit(ctx, oid)
	if err != nil {
		return IntegrationResult{}, err
	}
	cmd := w.engine.cmd(ClassIntegration, op, op, "--no-edit", target)
	res, err := w.engine.run(ctx, w.dir, acceptsCodes(cmd, 1))
	if err != nil {
		return IntegrationResult{}, err
	}
	if res.ExitCode == 0 {
		return w.integrationResult(ctx)
	}
	return w.conflictOrError(ctx, cmd, res)
}

// Reset moves HEAD to oid with the given mode.
func (w *Worktree) Reset(ctx context.Context, oid string, mode ResetMode) (ResetResult, error) {
	switch mode {
	case ResetSoft, ResetMixed, ResetHard:
	default:
		return ResetResult{}, fmt.Errorf("%w: unknown reset mode %q", ErrInvalidArgument, mode)
	}
	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return ResetResult{}, err
	}
	defer release()

	target, err := w.repo.ResolveCommit(ctx, oid)
	if err != nil {
		return ResetResult{}, err
	}
	cmd := w.engine.cmd(ClassIntegration, "reset", "reset", "--"+string(mode), target)
	if _, err := w.engine.run(ctx, w.dir, cmd); err != nil {
		return ResetResult{}, err
	}
	headOID, err := w.engine.runText(ctx, w.dir, w.engine.cmd(ClassObserve, "head", "rev-parse", "HEAD"))
	if err != nil {
		return ResetResult{}, err
	}
	branch := ""
	branchRes, branchErr := w.engine.run(ctx, w.dir,
		acceptsCodes(w.engine.cmd(ClassObserve, "branch", "rev-parse", "--abbrev-ref", "HEAD"), 1, 128))
	if branchErr == nil && branchRes.ExitCode == 0 {
		branch = strings.TrimSpace(branchRes.Stdout)
		if branch == "HEAD" {
			branch = ""
		}
	}
	return ResetResult{OID: headOID, Branch: branch}, nil
}

// ContinueOperation continues the in-progress merge/rebase/cherry-pick/revert.
func (w *Worktree) ContinueOperation(ctx context.Context) (IntegrationResult, error) {
	state, err := w.OperationState(ctx)
	if err != nil {
		return IntegrationResult{}, err
	}
	if state == OperationNone {
		return IntegrationResult{}, ErrNoOperation
	}
	if state == OperationBisect {
		return IntegrationResult{}, ErrBisectInProgress
	}
	files, err := w.unmergedFiles(ctx)
	if err != nil {
		return IntegrationResult{}, err
	}
	if len(files) > 0 {
		return IntegrationResult{Conflict: true, Files: files}, &UnresolvedError{Files: files}
	}

	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return IntegrationResult{}, err
	}
	defer release()

	cmd := w.engine.cmd(ClassIntegration, "continue",
		"-c", "core.editor=true", "-c", "sequence.editor=true", string(state), "--continue")
	res, err := w.engine.run(ctx, w.dir, acceptsCodes(cmd, 1))
	if err != nil {
		return IntegrationResult{}, err
	}
	if res.ExitCode != 0 {
		if remaining, remainingErr := w.unmergedFiles(ctx); remainingErr == nil && len(remaining) > 0 {
			return IntegrationResult{Conflict: true, Files: remaining}, &UnresolvedError{Files: remaining}
		}
		return IntegrationResult{}, commandErrorFor(cmd, res)
	}
	return w.integrationResult(ctx)
}

// AbortOperation aborts the in-progress merge/rebase/cherry-pick/revert.
func (w *Worktree) AbortOperation(ctx context.Context) (OperationKind, error) {
	state, err := w.OperationState(ctx)
	if err != nil {
		return OperationNone, err
	}
	if state == OperationNone {
		return OperationNone, ErrNoOperation
	}
	if state == OperationBisect {
		return OperationNone, ErrBisectInProgress
	}

	release, err := w.queue.acquire(ctx, "worktree:"+w.dir)
	if err != nil {
		return OperationNone, err
	}
	defer release()

	cmd := w.engine.cmd(ClassIntegration, "abort", string(state), "--abort")
	if _, err := w.engine.run(ctx, w.dir, cmd); err != nil {
		return OperationNone, err
	}
	return state, nil
}

func (w *Worktree) conflictOrError(ctx context.Context, cmd command, res execx.Result) (IntegrationResult, error) {
	state, stateErr := w.OperationState(ctx)
	if stateErr == nil && state != OperationNone {
		files, filesErr := w.unmergedFiles(ctx)
		if filesErr == nil && len(files) > 0 {
			return IntegrationResult{Conflict: true, Files: files}, nil
		}
	}
	return IntegrationResult{}, commandErrorFor(cmd, res)
}

func (w *Worktree) integrationResult(ctx context.Context) (IntegrationResult, error) {
	res, err := w.engine.run(ctx, w.dir,
		acceptsCodes(w.engine.cmd(ClassObserve, "head", "rev-parse", "--verify", "HEAD"), 1, 128))
	if err != nil {
		return IntegrationResult{}, err
	}
	if res.ExitCode != 0 {
		return IntegrationResult{}, nil
	}
	return IntegrationResult{HeadOID: strings.TrimSpace(res.Stdout)}, nil
}

func (w *Worktree) unmergedFiles(ctx context.Context) ([]string, error) {
	cmd := w.engine.cmd(ClassObserve, "unmerged", "diff", "--name-only", "-z", "--diff-filter=U", "--")
	cmd.stdoutBudget = 4 << 20
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return nil, err
	}
	var files []string
	for _, record := range strings.Split(res.Stdout, "\x00") {
		if record != "" {
			files = append(files, record)
		}
	}
	return files, nil
}
