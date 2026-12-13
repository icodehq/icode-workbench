package storage

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// MoveOptions identifies a host data move. From and To are resolved
// locations; LocationFile is the fixed pointer beside which the journal lives.
type MoveOptions struct {
	From         Location
	To           Location
	LocationFile string
	PendingFile  string
	Report       func(Progress)
}

// MoveResult reports what the move produced.
type MoveResult struct {
	DataDir        string `json:"dataDir"`
	WorktreeRoot   string `json:"worktreeRoot"`
	MovedWorktrees int    `json:"movedWorktrees"`
	Bytes          int64  `json:"bytes"`
}

// Move copies a host's data and managed worktrees to a new directory, rewrites
// the host DB paths, re-links Git worktrees, and finally commits the location
// pointer. The old data is never deleted here; Cleanup does that after the new
// host has started successfully.
func Move(ctx context.Context, opts MoveOptions) (result MoveResult, err error) {
	if opts.To.WorktreeRoot == "" {
		opts.To.WorktreeRoot = DefaultWorktreeRoot(opts.To.DataDir)
	}
	if err := ValidateMove(opts.From, opts.To); err != nil {
		return MoveResult{}, err
	}
	if opts.LocationFile == "" {
		return MoveResult{}, fmt.Errorf("%w: location file is required", ErrInvalidPath)
	}
	location, err := ResolveLocation(opts.From.DataDir, opts.From.WorktreeRoot, opts.LocationFile)
	if err != nil {
		return MoveResult{}, err
	}
	if samePath(location.DataDir, opts.To.DataDir) && opts.PendingFile != "" {
		// The previous attempt committed but died before removing the pending
		// file. Treat the move as complete.
		_ = os.Remove(JournalPath(opts.LocationFile))
		_ = os.Remove(opts.PendingFile)
		return MoveResult{DataDir: opts.To.DataDir, WorktreeRoot: opts.To.WorktreeRoot}, nil
	}
	sourceBytes, _, err := CheckFreeSpace(ctx, opts.From, opts.To)
	if err != nil {
		return MoveResult{}, err
	}
	if opts.Report != nil {
		opts.Report(Progress{Phase: "prepare", Total: sourceBytes})
	}
	journalPath := JournalPath(opts.LocationFile)
	journal := Journal{
		Version: 1, Phase: "copying", From: opts.From, To: opts.To,
		Target: opts.To.DataDir, UpdatedAt: time.Now().UTC(),
	}
	parent := filepath.Dir(opts.To.DataDir)
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return MoveResult{}, err
	}
	staging := fmt.Sprintf("%s.icode-migrating-%d", opts.To.DataDir, time.Now().UnixNano())
	journal.Staging = staging
	if err := SaveJournal(journalPath, journal); err != nil {
		return MoveResult{}, err
	}
	cleanupStaging := true
	defer func() {
		if cleanupStaging && staging != "" {
			_ = os.RemoveAll(staging)
		}
	}()

	// Copy host files, then the complete worktree root. Copying the whole root
	// also carries unmanaged/legacy directories so the old root can be removed
	// safely during cleanup.
	if err := os.MkdirAll(staging, 0o700); err != nil {
		return MoveResult{}, err
	}
	if opts.Report != nil {
		opts.Report(Progress{Phase: "copy-host"})
	}
	if err := CopyHostData(ctx, opts.From.DataDir, staging, opts.Report); err != nil {
		return MoveResult{}, err
	}
	worktreeStage := filepath.Join(staging, "worktrees")
	if opts.Report != nil {
		opts.Report(Progress{Phase: "copy-worktrees"})
	}
	if _, statErr := os.Stat(opts.From.WorktreeRoot); statErr == nil {
		if err := CopyPath(ctx, opts.From.WorktreeRoot, worktreeStage); err != nil {
			return MoveResult{}, fmt.Errorf("storage: copy worktrees: %w", err)
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return MoveResult{}, statErr
	} else if err := os.MkdirAll(worktreeStage, 0o700); err != nil {
		return MoveResult{}, err
	}

	if opts.Report != nil {
		opts.Report(Progress{Phase: "update-database"})
	}
	store, err := hostdata.Open(filepath.Join(staging, "host.db"))
	if err != nil {
		return MoveResult{}, fmt.Errorf("storage: open copied host database: %w", err)
	}
	repos, err := store.Repositories().List(ctx)
	if err != nil {
		_ = store.Close()
		return MoveResult{}, err
	}
	repoPaths := make(map[string]string, len(repos))
	for _, repo := range repos {
		if IsSubpath(opts.From.DataDir, repo.Path) || IsSubpath(opts.From.WorktreeRoot, repo.Path) {
			_ = store.Close()
			return MoveResult{}, fmt.Errorf("%w: repository %s lives inside the data directory", ErrMoveFailed, repo.Path)
		}
		repoPaths[repo.ID] = repo.Path
	}
	worktrees, err := store.Worktrees().ListAll(ctx)
	if err != nil {
		_ = store.Close()
		return MoveResult{}, err
	}
	now := time.Now().UTC()
	type movedWorktree struct {
		id       string
		repoPath string
		oldPath  string
		newPath  string
	}
	var moved []movedWorktree
	for _, wt := range worktrees {
		if wt.Kind != hostdata.WorktreeKindManaged || !IsSubpath(opts.From.WorktreeRoot, wt.Path) {
			continue
		}
		repoPath, ok := repoPaths[wt.RepoID]
		if !ok {
			_ = store.Close()
			return MoveResult{}, fmt.Errorf("%w: worktree %s has no repository", ErrMoveFailed, wt.ID)
		}
		rel, err := filepath.Rel(opts.From.WorktreeRoot, wt.Path)
		if err != nil {
			_ = store.Close()
			return MoveResult{}, err
		}
		newPath := filepath.Join(opts.To.WorktreeRoot, rel)
		if err := store.Worktrees().UpdatePath(ctx, wt.ID, newPath, hostdata.PathKey(newPath), now); err != nil {
			_ = store.Close()
			return MoveResult{}, err
		}
		moved = append(moved, movedWorktree{id: wt.ID, repoPath: repoPath, oldPath: wt.Path, newPath: newPath})
	}
	attachments, err := store.Chat().AllAttachments(ctx)
	if err != nil {
		_ = store.Close()
		return MoveResult{}, err
	}
	for _, attachment := range attachments {
		if !IsSubpath(opts.From.DataDir, attachment.Path) {
			continue
		}
		rel, err := filepath.Rel(opts.From.DataDir, attachment.Path)
		if err != nil {
			_ = store.Close()
			return MoveResult{}, err
		}
		newPath := filepath.Join(opts.To.DataDir, rel)
		if err := store.Chat().UpdateAttachmentPath(ctx, attachment.SessionID, attachment.AttachmentID, newPath); err != nil {
			_ = store.Close()
			return MoveResult{}, err
		}
	}
	if err := store.Close(); err != nil {
		return MoveResult{}, err
	}

	// Commit the copied directory before touching Git links, so repair operates
	// on the final paths. Until the location file is written the old data and
	// the old Git links are the source of truth; rollback repairs them.
	journal.Phase = "committing"
	for _, wt := range moved {
		journal.Worktrees = append(journal.Worktrees, JournalWorktree{
			RepoPath: wt.repoPath, OldPath: wt.oldPath, NewPath: wt.newPath,
		})
	}
	if err := SaveJournal(journalPath, journal); err != nil {
		return MoveResult{}, err
	}
	if err := EnsureEmptyTarget(opts.To.DataDir); err != nil {
		return MoveResult{}, err
	}
	if _, err := os.Stat(opts.To.DataDir); err == nil {
		if err := os.Remove(opts.To.DataDir); err != nil {
			return MoveResult{}, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return MoveResult{}, err
	}
	if err := os.Rename(staging, opts.To.DataDir); err != nil {
		return MoveResult{}, fmt.Errorf("storage: commit copied data: %w", err)
	}
	cleanupStaging = false
	journal.Staging = ""

	// PathKey resolves symlinks (macOS /var -> /private/var). The final path
	// did not exist when the staged DB was updated, so refresh the keys now
	// that the target is in place.
	finalStore, err := hostdata.Open(filepath.Join(opts.To.DataDir, "host.db"))
	if err != nil {
		rollbackErr := rollbackMove(context.Background(), journalPath, journal, nil)
		return MoveResult{}, errors.Join(fmt.Errorf("storage: reopen moved database: %w", err), rollbackErr)
	}
	for _, wt := range moved {
		if err := finalStore.Worktrees().UpdatePath(ctx, wt.id, wt.newPath, hostdata.PathKey(wt.newPath), now); err != nil {
			_ = finalStore.Close()
			rollbackErr := rollbackMove(context.Background(), journalPath, journal, nil)
			return MoveResult{}, errors.Join(fmt.Errorf("storage: refresh worktree path key: %w", err), rollbackErr)
		}
	}
	if err := finalStore.Close(); err != nil {
		rollbackErr := rollbackMove(context.Background(), journalPath, journal, nil)
		return MoveResult{}, errors.Join(err, rollbackErr)
	}

	runner, err := execx.NewLocal(execx.Options{})
	if err != nil {
		rollbackErr := rollbackMove(context.Background(), journalPath, journal, nil)
		return MoveResult{}, errors.Join(err, rollbackErr)
	}
	engine, err := gitx.New(runner, gitx.Options{ProbeDir: opts.To.DataDir})
	if err != nil {
		rollbackErr := rollbackMove(context.Background(), journalPath, journal, nil)
		return MoveResult{}, errors.Join(err, rollbackErr)
	}
	reposByPath := make(map[string]*gitx.Repository)
	for index := range journal.Worktrees {
		wt := &journal.Worktrees[index]
		repo, ok := reposByPath[wt.RepoPath]
		if !ok {
			repo, err = engine.OpenRepository(ctx, wt.RepoPath)
			if err != nil {
				rollbackErr := rollbackMove(context.Background(), journalPath, journal, reposByPath)
				return MoveResult{}, errors.Join(fmt.Errorf("storage: open repository %s: %w", wt.RepoPath, err), rollbackErr)
			}
			reposByPath[wt.RepoPath] = repo
		}
		if _, statErr := os.Stat(wt.NewPath); statErr != nil {
			// Missing worktrees keep their rewritten path; the host will mark
			// them missing on reconcile. Nothing to repair.
			wt.Repaired = true
			if err := SaveJournal(journalPath, journal); err != nil {
				return MoveResult{}, err
			}
			continue
		}
		if opts.Report != nil {
			opts.Report(Progress{Phase: "repair", Current: wt.NewPath})
		}
		if err := repo.RepairWorktree(ctx, wt.NewPath); err != nil {
			rollbackErr := rollbackMove(context.Background(), journalPath, journal, reposByPath)
			return MoveResult{}, errors.Join(fmt.Errorf("storage: repair worktree %s: %w", wt.NewPath, err), rollbackErr)
		}
		wt.Repaired = true
		if err := SaveJournal(journalPath, journal); err != nil {
			return MoveResult{}, err
		}
	}

	committed := Location{
		Version:      locationVersion,
		DataDir:      opts.To.DataDir,
		WorktreeRoot: opts.To.WorktreeRoot,
		Previous: &Previous{
			DataDir: opts.From.DataDir, WorktreeRoot: opts.From.WorktreeRoot,
			MovedAt: time.Now().UTC(),
		},
	}
	if err := SaveLocation(opts.LocationFile, committed); err != nil {
		rollbackErr := rollbackMove(context.Background(), journalPath, journal, reposByPath)
		return MoveResult{}, errors.Join(err, rollbackErr)
	}
	journal.Phase = "committed"
	_ = SaveJournal(journalPath, journal)
	_ = os.Remove(journalPath)
	if opts.PendingFile != "" {
		_ = os.Remove(opts.PendingFile)
	}
	if opts.Report != nil {
		opts.Report(Progress{Phase: "done", Total: sourceBytes})
	}
	return MoveResult{
		DataDir: opts.To.DataDir, WorktreeRoot: opts.To.WorktreeRoot,
		MovedWorktrees: len(moved), Bytes: sourceBytes,
	}, nil
}

// rollbackMove repairs already-rewritten Git links back to the old paths and
// removes the copied target. The old data was never modified.
func rollbackMove(ctx context.Context, journalPath string, journal Journal, repos map[string]*gitx.Repository) error {
	var problems []string
	engine := (*gitx.Engine)(nil)
	if len(journal.Worktrees) > 0 {
		runner, err := execx.NewLocal(execx.Options{})
		if err == nil {
			engine, err = gitx.New(runner, gitx.Options{ProbeDir: journal.From.DataDir})
		}
		if err != nil {
			problems = append(problems, err.Error())
		}
	}
	for _, wt := range journal.Worktrees {
		if _, err := os.Stat(wt.OldPath); err != nil {
			continue
		}
		if engine == nil {
			continue
		}
		repo := repos[wt.RepoPath]
		if repo == nil {
			repo, _ = engine.OpenRepository(ctx, wt.RepoPath)
		}
		if repo == nil {
			problems = append(problems, "could not open "+wt.RepoPath)
			continue
		}
		if err := repo.RepairWorktree(ctx, wt.OldPath); err != nil {
			problems = append(problems, err.Error())
		}
	}
	_ = os.RemoveAll(journal.Target)
	if journal.Staging != "" {
		_ = os.RemoveAll(journal.Staging)
	}
	_ = os.Remove(journalPath)
	if len(problems) > 0 {
		return fmt.Errorf("%w: rollback: %s", ErrMoveFailed, strings.Join(problems, "; "))
	}
	return nil
}

// Recover finishes or rolls back an interrupted move. It is safe to call when
// no journal exists.
func Recover(locationFile string) error {
	if locationFile == "" {
		return nil
	}
	journalPath := JournalPath(locationFile)
	journal, err := LoadJournal(journalPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	location, locErr := LoadLocation(locationFile)
	if locErr == nil && samePath(location.DataDir, journal.To.DataDir) {
		// The location pointer was committed; Git links were repaired before
		// that write. Drop the journal and let the new host start.
		return os.Remove(journalPath)
	}
	return rollbackMove(context.Background(), journalPath, journal, nil)
}

// Cleanup removes the previous host data and worktree root after the new
// location has been running successfully. It never removes the old data
// directory itself: for the legacy local layout that directory also holds the
// API database, TLS keys, Chromium profile, and logs.
func Cleanup(locationFile string) (int64, error) {
	location, err := LoadLocation(locationFile)
	if err != nil {
		return 0, err
	}
	if location.Previous == nil {
		return 0, nil
	}
	if _, err := os.Stat(filepath.Join(location.DataDir, "host.db")); err != nil {
		return 0, fmt.Errorf("%w: current host database is unavailable", ErrUnavailable)
	}
	previous := *location.Previous
	if samePath(previous.DataDir, location.DataDir) {
		return 0, nil
	}
	freed, err := RemoveHostData(previous.DataDir)
	if err != nil {
		return freed, err
	}
	if previous.WorktreeRoot != "" && !samePath(previous.WorktreeRoot, location.WorktreeRoot) {
		worktreeBytes, err := RemoveTree(previous.WorktreeRoot)
		freed += worktreeBytes
		if err != nil {
			return freed, err
		}
	}
	location.Previous = nil
	if err := SaveLocation(locationFile, location); err != nil {
		return freed, err
	}
	return freed, nil
}

// OldUsage reports the previous location and its current byte footprint.
func OldUsage(ctx context.Context, location Location) (*Usage, error) {
	if location.Previous == nil {
		return nil, nil
	}
	usage, err := HostDataUsage(ctx, location.Previous.DataDir, location.Previous.WorktreeRoot)
	if err != nil {
		return nil, err
	}
	return &usage, nil
}
