// Package trashx moves worktree paths into the operating system's trash and
// restores them later. It keeps a small manifest in the host data directory
// because OS trash records do not carry the worktree identity the API needs.
package trashx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// ErrUnavailable means the platform cannot provide a restorable trash.
var ErrUnavailable = errors.New("trashx: trash is unavailable")

// ErrEntryMissing means a stored trash entry no longer exists.
var ErrEntryMissing = errors.New("trashx: trash entry is missing")

// ErrDestinationExists means restore would overwrite an existing path.
var ErrDestinationExists = errors.New("trashx: restore destination exists")

// Item describes one path to trash.
type Item struct {
	RelPath string
	AbsPath string
	Kind    string
}

// Entry is one stored trash item.
type Entry struct {
	RelPath     string `json:"relPath"`
	Kind        string `json:"kind"`
	OriginalAbs string `json:"originalAbs"`
	StoredPath  string `json:"storedPath"`
	InfoPath    string `json:"infoPath,omitempty"`
	TrashRoot   string `json:"trashRoot,omitempty"`
	Restorable  bool   `json:"restorable"`
}

// Operation is one trash action.
type Operation struct {
	ID              string  `json:"id"`
	WorktreeID      string  `json:"worktreeId"`
	CreatedAtMillis int64   `json:"createdAtMillis"`
	Entries         []Entry `json:"entries"`
}

// Result is one per-item trash outcome.
type Result struct {
	RelPath   string
	OK        bool
	Permanent bool
	Err       error
}

type manifest struct {
	Version    int         `json:"version"`
	Operations []Operation `json:"operations"`
}

// Store is a manifest-backed trash store.
type Store struct {
	dir      string
	manifest string
}

// New prepares the manifest directory and drops operations older than seven
// days from the manifest. Trash data itself is owned by the OS.
func New(dataDir string) (*Store, error) {
	if dataDir == "" {
		return nil, fmt.Errorf("%w: empty data directory", ErrUnavailable)
	}
	dir := filepath.Join(dataDir, "trash")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	store := &Store{dir: dir, manifest: filepath.Join(dir, "manifest.json")}
	if err := store.purgeOld(); err != nil {
		return nil, err
	}
	return store, nil
}

// Trash moves items into the OS trash. It is transactional per item; the
// manifest is written for the successes before returning.
func (s *Store) Trash(ctx context.Context, worktreeID string, items []Item) (Operation, []Result, error) {
	if worktreeID == "" {
		return Operation{}, nil, fmt.Errorf("%w: empty worktree", ErrUnavailable)
	}
	results := make([]Result, 0, len(items))
	entries := make([]Entry, 0, len(items))
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return Operation{}, results, err
		}
		result := Result{RelPath: item.RelPath}
		entry, err := trashItem(ctx, item)
		if err != nil {
			result.Err = err
			results = append(results, result)
			continue
		}
		result.OK = true
		entries = append(entries, entry)
		results = append(results, result)
	}
	if len(entries) == 0 {
		var first error
		for _, result := range results {
			if result.Err != nil {
				first = result.Err
				break
			}
		}
		if first == nil {
			first = fmt.Errorf("%w: nothing to trash", ErrUnavailable)
		}
		return Operation{}, results, first
	}
	operation := Operation{
		ID:              newOperationID(),
		WorktreeID:      worktreeID,
		CreatedAtMillis: time.Now().UnixMilli(),
		Entries:         entries,
	}
	current, err := s.load()
	if err != nil {
		// Undo the moves: a trash operation without a manifest cannot restore.
		for _, entry := range entries {
			_ = restoreEntry(entry)
		}
		return Operation{}, results, err
	}
	current.Operations = append(current.Operations, operation)
	if err := s.save(current); err != nil {
		for _, entry := range entries {
			_ = restoreEntry(entry)
		}
		return Operation{}, results, err
	}
	return operation, results, nil
}

// Restore moves every entry of one operation back. validate receives the
// absolute original path and must reject paths outside the current worktree.
func (s *Store) Restore(ctx context.Context, worktreeID, operationID string, validate func(string) error) ([]Result, error) {
	current, err := s.load()
	if err != nil {
		return nil, err
	}
	index := -1
	for i, operation := range current.Operations {
		if operation.ID == operationID && operation.WorktreeID == worktreeID {
			index = i
			break
		}
	}
	if index == -1 {
		return nil, fmt.Errorf("%w: operation not found", ErrEntryMissing)
	}
	operation := current.Operations[index]
	results := make([]Result, 0, len(operation.Entries))
	remaining := make([]Entry, 0, len(operation.Entries))
	for _, entry := range operation.Entries {
		if err := ctx.Err(); err != nil {
			return results, err
		}
		result := Result{RelPath: entry.RelPath}
		if !entry.Restorable {
			result.Err = fmt.Errorf("%w: this entry cannot be restored", ErrUnavailable)
			results = append(results, result)
			remaining = append(remaining, entry)
			continue
		}
		if validate != nil {
			if err := validate(entry.OriginalAbs); err != nil {
				result.Err = err
				results = append(results, result)
				remaining = append(remaining, entry)
				continue
			}
		}
		if err := restoreEntry(entry); err != nil {
			result.Err = err
			results = append(results, result)
			remaining = append(remaining, entry)
			continue
		}
		result.OK = true
		results = append(results, result)
	}
	if len(remaining) == 0 {
		current.Operations = append(current.Operations[:index], current.Operations[index+1:]...)
	} else {
		current.Operations[index].Entries = remaining
	}
	if err := s.save(current); err != nil {
		return results, err
	}
	return results, nil
}

// List returns the operations for one worktree, newest first.
func (s *Store) List(worktreeID string) ([]Operation, error) {
	current, err := s.load()
	if err != nil {
		return nil, err
	}
	out := make([]Operation, 0)
	for index := len(current.Operations) - 1; index >= 0; index-- {
		if current.Operations[index].WorktreeID == worktreeID {
			out = append(out, current.Operations[index])
		}
	}
	return out, nil
}

func (s *Store) load() (manifest, error) {
	data, err := os.ReadFile(s.manifest)
	if errors.Is(err, os.ErrNotExist) {
		return manifest{Version: 1}, nil
	}
	if err != nil {
		return manifest{}, err
	}
	var current manifest
	if err := json.Unmarshal(data, &current); err != nil {
		return manifest{}, err
	}
	if current.Version == 0 {
		current.Version = 1
	}
	return current, nil
}

func (s *Store) save(current manifest) error {
	current.Version = 1
	data, err := json.MarshalIndent(current, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(s.dir, "manifest-*.tmp")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer func() {
		_ = os.Remove(name)
	}()
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(name, s.manifest)
}

func (s *Store) purgeOld() error {
	current, err := s.load()
	if err != nil {
		return err
	}
	cutoff := time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	kept := current.Operations[:0]
	for _, operation := range current.Operations {
		if operation.CreatedAtMillis >= cutoff {
			kept = append(kept, operation)
		}
	}
	if len(kept) == len(current.Operations) {
		return nil
	}
	current.Operations = kept
	return s.save(current)
}

func newOperationID() string {
	var buffer [8]byte
	_, _ = rand.Read(buffer[:])
	return "tr_" + hex.EncodeToString(buffer[:])
}
