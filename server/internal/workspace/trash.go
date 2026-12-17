package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/trashx"
)

// TrashEntry is one stored file in a trash operation.
type TrashEntry struct {
	Path       string
	Kind       string
	Restorable bool
	Permanent  bool
}

// TrashItemResult is one per-path trash outcome.
type TrashItemResult struct {
	Path      string
	OK        bool
	Permanent bool
	Err       error
}

// TrashResult is the outcome of one trash request.
type TrashResult struct {
	OperationID           string
	CreatedAtMillis       int64
	Entries               []TrashEntry
	Results               []TrashItemResult
	PermanentFallbackUsed bool
}

// TrashOperation is one restorable trash operation.
type TrashOperation struct {
	OperationID     string
	CreatedAtMillis int64
	Entries         []TrashEntry
}

type preparedTrash struct {
	path  string
	item  trashx.Item
	valid bool
	err   error
}

// TrashFiles moves paths into the OS trash, or permanently removes them when
// the trash is unavailable and the caller explicitly allows that fallback.
func (s *Service) TrashFiles(
	ctx context.Context,
	worktreeID string,
	paths []string,
	allowPermanentFallback bool,
) (TrashResult, error) {
	if len(paths) > maxFileMutations {
		return TrashResult{}, fmt.Errorf("%w: too many paths", ErrInvalidRequest)
	}
	if s.trash == nil {
		return TrashResult{}, fmt.Errorf("%w: trash is unavailable", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return TrashResult{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return TrashResult{}, err
	}
	defer handle.Close()

	prepared := make([]preparedTrash, 0, len(paths))
	items := make([]trashx.Item, 0, len(paths))
	for _, path := range collapseDescendants(paths) {
		entry := preparedTrash{path: path}
		if path == "" {
			entry.err = fmt.Errorf("%w: the worktree root cannot be trashed", ErrInvalidRequest)
			prepared = append(prepared, entry)
			continue
		}
		clean, err := cleanFileRelPath(path)
		if err != nil {
			entry.err = err
			prepared = append(prepared, entry)
			continue
		}
		for _, segment := range strings.Split(clean, "/") {
			if segment == ".git" {
				entry.err = fmt.Errorf("%w: git metadata cannot be trashed", ErrInvalidRequest)
				break
			}
		}
		if entry.err != nil {
			prepared = append(prepared, entry)
			continue
		}
		abs := filepath.Join(worktree.Path, filepath.FromSlash(clean))
		info, err := os.Lstat(abs)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				entry.err = fmt.Errorf("%w: %s", ErrPathNotFound, clean)
			} else {
				entry.err = fmt.Errorf("%w: %v", fsx.ErrPermission, err)
			}
			prepared = append(prepared, entry)
			continue
		}
		if info.Mode()&os.ModeSymlink != 0 {
			entry.err = fmt.Errorf("%w: %s", fsx.ErrSymlink, clean)
			prepared = append(prepared, entry)
			continue
		}
		kind := "file"
		if info.IsDir() {
			kind = "directory"
		}
		entry.valid = true
		entry.item = trashx.Item{RelPath: clean, AbsPath: abs, Kind: kind}
		items = append(items, entry.item)
		prepared = append(prepared, entry)
	}

	if len(items) == 0 {
		return TrashResult{Results: combineTrashResults(prepared, nil, nil)}, nil
	}
	operation, trashResults, err := s.trash.Trash(ctx, worktreeID, items)
	if err != nil {
		if allowPermanentFallback && errors.Is(err, trashx.ErrUnavailable) {
			permanent := s.removePermanently(ctx, handle, items)
			s.invalidateFileIndex(worktreeID)
			return TrashResult{
				Results:               combineTrashResults(prepared, nil, permanent),
				PermanentFallbackUsed: true,
			}, nil
		}
		return TrashResult{Results: combineTrashResults(prepared, nil, nil)}, err
	}

	trashed := make(map[string]trashx.Result, len(trashResults))
	failed := make([]trashx.Item, 0)
	for index, result := range trashResults {
		trashed[result.RelPath] = result
		if !result.OK && allowPermanentFallback && errors.Is(result.Err, trashx.ErrUnavailable) &&
			index < len(items) {
			failed = append(failed, items[index])
		}
	}
	var permanent map[string]TrashItemResult
	permanentFallback := false
	if len(failed) > 0 {
		permanent = s.removePermanently(ctx, handle, failed)
		permanentFallback = true
	}

	entries := make([]TrashEntry, 0, len(operation.Entries)+len(permanent))
	for _, entry := range operation.Entries {
		entries = append(entries, TrashEntry{
			Path: entry.RelPath, Kind: entry.Kind, Restorable: entry.Restorable,
		})
	}
	for path, result := range permanent {
		if result.OK {
			entries = append(entries, TrashEntry{
				Path: path, Kind: kindForItem(items, path), Permanent: true,
			})
		}
	}
	for _, entry := range entries {
		handle.Invalidate(entry.Path)
	}
	s.invalidateFileIndex(worktreeID)
	return TrashResult{
		OperationID:           operation.ID,
		CreatedAtMillis:       operation.CreatedAtMillis,
		Entries:               entries,
		Results:               combineTrashResults(prepared, trashed, permanent),
		PermanentFallbackUsed: permanentFallback,
	}, nil
}

// RestoreTrash moves one operation's entries back into the worktree.
func (s *Service) RestoreTrash(ctx context.Context, worktreeID, operationID string) ([]TrashItemResult, error) {
	if s.trash == nil {
		return nil, fmt.Errorf("%w: trash is unavailable", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return nil, err
	}
	defer handle.Close()

	validate := func(abs string) error {
		rel, err := filepath.Rel(worktree.Path, abs)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			return fmt.Errorf("%w: restore path is outside the worktree", ErrInvalidRequest)
		}
		for _, segment := range strings.Split(filepath.ToSlash(rel), "/") {
			if segment == ".git" {
				return fmt.Errorf("%w: git metadata cannot be restored", ErrInvalidRequest)
			}
		}
		return nil
	}
	results, err := s.trash.Restore(ctx, worktreeID, operationID, validate)
	if err != nil {
		return nil, err
	}
	restored := make([]TrashItemResult, 0, len(results))
	for _, result := range results {
		restored = append(restored, TrashItemResult{Path: result.RelPath, OK: result.OK, Err: result.Err})
		if result.OK {
			handle.Invalidate(result.RelPath)
		}
	}
	s.invalidateFileIndex(worktreeID)
	return restored, nil
}

// ListTrash returns the restorable operations for one worktree.
func (s *Service) ListTrash(ctx context.Context, worktreeID string) ([]TrashOperation, error) {
	if s.trash == nil {
		return nil, fmt.Errorf("%w: trash is unavailable", ErrInvalidRequest)
	}
	if _, err := s.fileWorktree(ctx, worktreeID); err != nil {
		return nil, err
	}
	operations, err := s.trash.List(worktreeID)
	if err != nil {
		return nil, err
	}
	out := make([]TrashOperation, 0, len(operations))
	for _, operation := range operations {
		entries := make([]TrashEntry, 0, len(operation.Entries))
		for _, entry := range operation.Entries {
			entries = append(entries, TrashEntry{
				Path: entry.RelPath, Kind: entry.Kind, Restorable: entry.Restorable,
			})
		}
		out = append(out, TrashOperation{
			OperationID: operation.ID, CreatedAtMillis: operation.CreatedAtMillis, Entries: entries,
		})
	}
	return out, nil
}

func (s *Service) removePermanently(
	ctx context.Context,
	handle *fsx.Workspace,
	items []trashx.Item,
) map[string]TrashItemResult {
	results := make(map[string]TrashItemResult, len(items))
	for _, item := range items {
		result := TrashItemResult{Path: item.RelPath, Permanent: true}
		result.Err = handle.Remove(ctx, item.RelPath, fsx.RemoveOptions{Recursive: true})
		result.OK = result.Err == nil
		results[item.RelPath] = result
	}
	return results
}

func combineTrashResults(
	prepared []preparedTrash,
	trashed map[string]trashx.Result,
	permanent map[string]TrashItemResult,
) []TrashItemResult {
	out := make([]TrashItemResult, 0, len(prepared))
	for _, entry := range prepared {
		if !entry.valid {
			out = append(out, TrashItemResult{Path: entry.path, Err: entry.err})
			continue
		}
		if permanent != nil {
			if result, ok := permanent[entry.item.RelPath]; ok {
				out = append(out, result)
				continue
			}
		}
		if trashed != nil {
			if result, ok := trashed[entry.item.RelPath]; ok {
				out = append(out, TrashItemResult{
					Path: entry.item.RelPath, OK: result.OK, Err: result.Err,
				})
				continue
			}
		}
		out = append(out, TrashItemResult{
			Path: entry.item.RelPath,
			Err:  fmt.Errorf("%w: trash result is missing", ErrInvalidRequest),
		})
	}
	return out
}

func kindForItem(items []trashx.Item, path string) string {
	for _, item := range items {
		if item.RelPath == path {
			return item.Kind
		}
	}
	return "file"
}
