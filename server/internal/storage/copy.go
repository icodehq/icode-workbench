package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// HostDataEntries are the files and directories owned by icodelet inside a
// host data directory. Worktrees are handled separately because their root may
// live outside the data directory (legacy WSL layout).
//
// When a new host-owned file is added, add it here; cleanup and migration rely
// on this list to avoid touching the API database, TLS keys, logs, or the
// Chromium profile that share the legacy AppData directory with the local host.
var HostDataEntries = []string{
	"host.db",
	"host.db-wal",
	"host.db-shm",
	"host.json",
	"host.lock",
	"providers",
	"agent-sessions",
	"activity",
	"chat-attachments",
}

// Progress describes one phase or byte interval of a copy.
type Progress struct {
	Phase   string
	Path    string
	Copied  int64
	Total   int64
	Current string
}

// CopyHostData copies the host-owned entries from srcDataDir into dstDataDir.
// Missing entries are skipped. Worktrees are not copied here.
func CopyHostData(ctx context.Context, srcDataDir, dstDataDir string, report func(Progress)) error {
	if err := os.MkdirAll(dstDataDir, 0o700); err != nil {
		return err
	}
	for _, name := range HostDataEntries {
		if err := ctx.Err(); err != nil {
			return err
		}
		src := filepath.Join(srcDataDir, name)
		if _, err := os.Lstat(src); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return err
		}
		dst := filepath.Join(dstDataDir, name)
		if report != nil {
			report(Progress{Phase: "copy", Path: src, Current: name})
		}
		if err := CopyPath(ctx, src, dst); err != nil {
			return fmt.Errorf("storage: copy %s: %w", name, err)
		}
	}
	return nil
}

// CopyPath copies a file, directory tree, or symlink. It preserves permission
// bits and modification times on a best-effort basis.
func CopyPath(ctx context.Context, src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		target, err := os.Readlink(src)
		if err != nil {
			return err
		}
		return os.Symlink(target, dst)
	case info.IsDir():
		if err := os.MkdirAll(dst, info.Mode().Perm()); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := CopyPath(ctx, filepath.Join(src, entry.Name()), filepath.Join(dst, entry.Name())); err != nil {
				return err
			}
		}
		_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
		return nil
	case info.Mode().IsRegular():
		if err := copyFile(ctx, src, dst, info); err != nil {
			return err
		}
		return nil
	default:
		return fmt.Errorf("unsupported file type at %s", src)
	}
}

func copyFile(ctx context.Context, src, dst string, info os.FileInfo) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, &contextReader{ctx: ctx, reader: in}); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
	return nil
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r *contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

// DirSize returns the sum of regular-file sizes under root. Symlinks are not
// followed. Missing paths contribute zero.
func DirSize(ctx context.Context, root string) (int64, error) {
	var total int64
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if entry.Type().IsRegular() {
			info, infoErr := entry.Info()
			if infoErr != nil {
				return nil
			}
			total += info.Size()
		}
		return nil
	})
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	return total, err
}

// HostDataUsage sums the host-owned entries and the worktree root. The worktree
// root is counted separately because the host data list excludes it.
func HostDataUsage(ctx context.Context, dataDir, worktreeRoot string) (Usage, error) {
	var usage Usage
	for _, name := range HostDataEntries {
		size, err := DirSize(ctx, filepath.Join(dataDir, name))
		if err != nil {
			return Usage{}, err
		}
		usage.HostBytes += size
	}
	worktrees, err := DirSize(ctx, worktreeRoot)
	if err != nil {
		return Usage{}, err
	}
	usage.WorktreeBytes = worktrees
	usage.TotalBytes = usage.HostBytes + usage.WorktreeBytes
	return usage, nil
}

// Usage is the byte breakdown reported by storage.info.
type Usage struct {
	TotalBytes    int64 `json:"totalBytes"`
	HostBytes     int64 `json:"hostBytes"`
	WorktreeBytes int64 `json:"worktreeBytes"`
}

// RemoveHostData removes the host-owned entries from dataDir. It does not
// remove the directory itself, the worktree root, or any unrelated files.
func RemoveHostData(dataDir string) (int64, error) {
	var freed int64
	for _, name := range HostDataEntries {
		path := filepath.Join(dataDir, name)
		size, err := DirSize(context.Background(), path)
		if err != nil {
			return freed, err
		}
		if err := os.RemoveAll(path); err != nil {
			return freed, err
		}
		freed += size
	}
	return freed, nil
}

// RemoveTree removes path and returns the bytes freed.
func RemoveTree(path string) (int64, error) {
	size, err := DirSize(context.Background(), path)
	if err != nil {
		return 0, err
	}
	if err := os.RemoveAll(path); err != nil {
		return size, err
	}
	return size, nil
}

// NearestExistingParent returns path if it exists, else its closest existing
// ancestor. It is used to probe free space for a not-yet-created target.
func NearestExistingParent(path string) (string, error) {
	current := filepath.Clean(path)
	for {
		if _, err := os.Stat(current); err == nil {
			return current, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(current)
		if parent == current {
			return "", fmt.Errorf("%w: no existing parent for %s", ErrInvalidPath, path)
		}
		current = parent
	}
}

// EnsureEmptyTarget accepts a nonexistent path or an empty directory.
func EnsureEmptyTarget(path string) error {
	entries, err := os.ReadDir(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if len(entries) > 0 {
		return ErrNotEmpty
	}
	return nil
}

// ValidateMove checks the source and destination before a copy starts.
func ValidateMove(from, to Location) error {
	if err := ValidateLocation(from); err != nil {
		return err
	}
	if err := ValidateLocation(to); err != nil {
		return err
	}
	if samePath(from.DataDir, to.DataDir) {
		return fmt.Errorf("%w: the data directory is already at that location", ErrInvalidPath)
	}
	if !samePath(to.WorktreeRoot, DefaultWorktreeRoot(to.DataDir)) {
		return fmt.Errorf("%w: the new worktree directory must be %s", ErrInvalidPath, DefaultWorktreeRoot(to.DataDir))
	}
	if IsSubpath(from.DataDir, to.DataDir) || IsSubpath(to.DataDir, from.DataDir) {
		return fmt.Errorf("%w: the new data directory overlaps the old one", ErrInvalidPath)
	}
	if IsSubpath(from.WorktreeRoot, to.WorktreeRoot) || IsSubpath(to.WorktreeRoot, from.WorktreeRoot) {
		return fmt.Errorf("%w: the new worktree directory overlaps the old one", ErrInvalidPath)
	}
	if IsSubpath(from.WorktreeRoot, to.DataDir) || IsSubpath(to.WorktreeRoot, from.DataDir) {
		return fmt.Errorf("%w: the data and worktree directories overlap", ErrInvalidPath)
	}
	if _, err := os.Stat(filepath.Join(from.DataDir, "host.db")); err != nil {
		return fmt.Errorf("%w: host database is unavailable: %v", ErrUnavailable, err)
	}
	parent := filepath.Dir(to.DataDir)
	parentInfo, err := os.Stat(parent)
	if err != nil {
		return fmt.Errorf("%w: destination parent %s is unavailable: %v", ErrInvalidPath, parent, err)
	}
	if !parentInfo.IsDir() {
		return fmt.Errorf("%w: destination parent %s is not a directory", ErrInvalidPath, parent)
	}
	if err := EnsureEmptyTarget(to.DataDir); err != nil {
		return err
	}
	return nil
}

// CheckFreeSpace compares the source footprint with the destination volume.
func CheckFreeSpace(ctx context.Context, from, to Location) (int64, int64, error) {
	usage, err := HostDataUsage(ctx, from.DataDir, from.WorktreeRoot)
	if err != nil {
		return 0, 0, err
	}
	probe, err := NearestExistingParent(to.DataDir)
	if err != nil {
		return usage.TotalBytes, 0, err
	}
	free, err := AvailableBytes(probe)
	if err != nil {
		return usage.TotalBytes, 0, err
	}
	const margin = 64 << 20
	if free < usage.TotalBytes+margin {
		return usage.TotalBytes, free, ErrNoSpace
	}
	return usage.TotalBytes, free, nil
}
