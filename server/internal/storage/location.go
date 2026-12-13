// Package storage owns the host data directory layout and its move/cleanup
// workflow. It deliberately knows nothing about sessions; the host stops them
// before asking for a move.
package storage

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	LocationFileName = "host-location.json"
	PendingFileName  = "pending-move.json"
	JournalFileName  = "move-journal.json"
	locationVersion  = 1
)

var (
	ErrInvalidPath = errors.New("storage: invalid path")
	ErrNotEmpty    = errors.New("storage: target is not empty")
	ErrNoSpace     = errors.New("storage: not enough free space")
	ErrBusy        = errors.New("storage: host is busy")
	ErrMoveFailed  = errors.New("storage: move failed")
	ErrUnavailable = errors.New("storage: unavailable")
)

// Location is the durable pointer to a host's data directory. It lives in a
// fixed location outside the data directory so it survives a move.
type Location struct {
	Version      int       `json:"version"`
	DataDir      string    `json:"dataDir"`
	WorktreeRoot string    `json:"worktreeRoot"`
	Previous     *Previous `json:"previous,omitempty"`
}

// Previous is the location that the current data was moved from.
type Previous struct {
	DataDir      string    `json:"dataDir"`
	WorktreeRoot string    `json:"worktreeRoot"`
	MovedAt      time.Time `json:"movedAt"`
}

// PendingMove is written by the host before it exits and consumed by the
// supervisor-run storage-move command.
type PendingMove struct {
	From         Location  `json:"from"`
	To           Location  `json:"to"`
	LocationFile string    `json:"locationFile"`
	RequestedAt  time.Time `json:"requestedAt"`
}

// Journal records an in-flight move in the fixed location directory. It lets
// the next start roll back a move that died after Git metadata was rewritten.
type Journal struct {
	Version   int               `json:"version"`
	Phase     string            `json:"phase"` // copying, committing, repairing, committed
	From      Location          `json:"from"`
	To        Location          `json:"to"`
	Target    string            `json:"target"`
	Staging   string            `json:"staging"`
	Worktrees []JournalWorktree `json:"worktrees,omitempty"`
	UpdatedAt time.Time         `json:"updatedAt"`
}

// JournalWorktree tracks one managed worktree whose Git link was rewritten.
type JournalWorktree struct {
	RepoPath string `json:"repoPath"`
	OldPath  string `json:"oldPath"`
	NewPath  string `json:"newPath"`
	Repaired bool   `json:"repaired"`
}

// DefaultWorktreeRoot is the managed-worktree directory for a data directory.
func DefaultWorktreeRoot(dataDir string) string {
	return filepath.Join(dataDir, "worktrees")
}

// ResolveLocation returns the effective location. An absent location file
// means the legacy defaults. The location file itself is never inside the
// data directory in the layouts this package creates.
func ResolveLocation(defaultDataDir, defaultWorktreeRoot, locationFile string) (Location, error) {
	defaultDataDir = filepath.Clean(defaultDataDir)
	if defaultWorktreeRoot == "" {
		defaultWorktreeRoot = DefaultWorktreeRoot(defaultDataDir)
	}
	defaults := Location{
		Version:      locationVersion,
		DataDir:      defaultDataDir,
		WorktreeRoot: filepath.Clean(defaultWorktreeRoot),
	}
	if err := ValidateLocation(defaults); err != nil {
		return Location{}, err
	}
	if strings.TrimSpace(locationFile) == "" {
		return defaults, nil
	}
	raw, err := os.ReadFile(locationFile)
	if errors.Is(err, os.ErrNotExist) {
		return defaults, nil
	}
	if err != nil {
		return Location{}, fmt.Errorf("storage: read location file: %w", err)
	}
	var loc Location
	if err := json.Unmarshal(raw, &loc); err != nil {
		return Location{}, fmt.Errorf("storage: parse location file: %w", err)
	}
	if loc.DataDir == "" {
		loc.DataDir = defaults.DataDir
	}
	if loc.WorktreeRoot == "" {
		loc.WorktreeRoot = defaults.WorktreeRoot
	}
	loc.DataDir = filepath.Clean(loc.DataDir)
	loc.WorktreeRoot = filepath.Clean(loc.WorktreeRoot)
	if loc.Version == 0 {
		loc.Version = locationVersion
	}
	if err := ValidateLocation(loc); err != nil {
		return Location{}, err
	}
	return loc, nil
}

// ValidateLocation requires absolute, clean data and worktree roots.
func ValidateLocation(loc Location) error {
	if strings.IndexByte(loc.DataDir, 0) >= 0 || !filepath.IsAbs(loc.DataDir) {
		return fmt.Errorf("%w: data directory must be absolute", ErrInvalidPath)
	}
	if strings.IndexByte(loc.WorktreeRoot, 0) >= 0 || !filepath.IsAbs(loc.WorktreeRoot) {
		return fmt.Errorf("%w: worktree directory must be absolute", ErrInvalidPath)
	}
	if samePath(loc.DataDir, loc.WorktreeRoot) {
		return fmt.Errorf("%w: data and worktree directories must differ", ErrInvalidPath)
	}
	return nil
}

// LoadLocation reads a location file. Callers that may have no file should use
// ResolveLocation instead.
func LoadLocation(path string) (Location, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return Location{}, err
	}
	var loc Location
	if err := json.Unmarshal(raw, &loc); err != nil {
		return Location{}, err
	}
	return loc, nil
}

// SaveLocation writes the location file atomically with 0600 permissions.
func SaveLocation(path string, loc Location) error {
	if err := ValidateLocation(loc); err != nil {
		return err
	}
	if loc.Version == 0 {
		loc.Version = locationVersion
	}
	return writeJSONAtomic(path, loc)
}

// PendingPath is the pending-move file derived from the location file. The
// suffix keeps multiple WSL scopes from sharing one pending request.
func PendingPath(locationFile string) string {
	return locationFile + ".pending"
}

// JournalPath is the recovery journal derived from the location file.
func JournalPath(locationFile string) string {
	return locationFile + ".journal"
}

// LoadPending reads a pending move.
func LoadPending(path string) (PendingMove, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return PendingMove{}, err
	}
	var pending PendingMove
	if err := json.Unmarshal(raw, &pending); err != nil {
		return PendingMove{}, err
	}
	return pending, nil
}

// SavePending writes a pending move atomically.
func SavePending(path string, pending PendingMove) error {
	return writeJSONAtomic(path, pending)
}

// LoadJournal reads a move journal.
func LoadJournal(path string) (Journal, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return Journal{}, err
	}
	var journal Journal
	if err := json.Unmarshal(raw, &journal); err != nil {
		return Journal{}, err
	}
	return journal, nil
}

// SaveJournal writes a move journal atomically.
func SaveJournal(path string, journal Journal) error {
	journal.UpdatedAt = time.Now().UTC()
	return writeJSONAtomic(path, journal)
}

func writeJSONAtomic(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tempName := temp.Name()
	defer os.Remove(tempName)
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempName, path)
}

// samePath compares paths case-insensitively on Windows. The package is also
// used by the Linux WSL guest, where paths are case-sensitive.
func samePath(a, b string) bool {
	a = filepath.Clean(a)
	b = filepath.Clean(b)
	if os.PathSeparator == '\\' {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// IsSubpath reports whether child is inside parent (or equal).
func IsSubpath(parent, child string) bool {
	parent = filepath.Clean(parent)
	child = filepath.Clean(child)
	rel, err := filepath.Rel(parent, child)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
