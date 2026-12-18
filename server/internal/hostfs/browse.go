// Package hostfs serves the host-side directory browser used for repository onboarding.
//
// It exposes directory names only: no file contents, no symlink traversal in
// listings, and a bounded result. The browser is intentionally independent of
// the workspace-rooted fsx package because repository onboarding may start
// outside any workspace.
package hostfs

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	defaultMaxEntries = 1000
	maxPathBytes      = 4096
)

var (
	ErrInvalidPath  = errors.New("hostfs: invalid path")
	ErrPathNotFound = errors.New("hostfs: path not found")
	ErrNotDirectory = errors.New("hostfs: path is not a directory")
)

// Entry is one child directory.
type Entry struct {
	Name   string
	Path   string
	HasGit bool
}

// Result is one directory listing.
type Result struct {
	Path      string
	Parent    string
	Home      string
	Entries   []Entry
	Truncated bool
}

// Browser lists directories on the host. HomeDir and MaxEntries are seams for
// tests; production uses NewBrowser.
type Browser struct {
	HomeDir    func() (string, error)
	MaxEntries int
}

// NewBrowser returns a browser rooted at the host user's home directory.
func NewBrowser() *Browser {
	return &Browser{HomeDir: os.UserHomeDir, MaxEntries: defaultMaxEntries}
}

// Browse lists the directories under path. An empty path starts at Home.
func (b *Browser) Browse(ctx context.Context, path string, showHidden bool) (Result, error) {
	if ctx == nil {
		return Result{}, fmt.Errorf("%w: nil context", ErrInvalidPath)
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	maxEntries := b.MaxEntries
	if maxEntries <= 0 {
		maxEntries = defaultMaxEntries
	}
	home, _ := b.home()
	if path == "" {
		if home == "" {
			return Result{}, fmt.Errorf("%w: home directory is unavailable", ErrInvalidPath)
		}
		path = home
	}
	cleaned, err := cleanPath(path)
	if err != nil {
		return Result{}, err
	}
	// Resolve a symlinked starting point so the returned path can be used for
	// registration, which refuses symlinks. List entries themselves never
	// follow symlinks.
	resolved, err := filepath.EvalSymlinks(cleaned)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Result{}, fmt.Errorf("%w: %s", ErrPathNotFound, path)
		}
		return Result{}, fmt.Errorf("%w: %s: %v", ErrInvalidPath, path, err)
	}
	info, err := os.Stat(resolved)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Result{}, fmt.Errorf("%w: %s", ErrPathNotFound, path)
		}
		return Result{}, fmt.Errorf("%w: %s: %v", ErrInvalidPath, path, err)
	}
	if !info.IsDir() {
		return Result{}, fmt.Errorf("%w: %s", ErrNotDirectory, path)
	}

	dirents, err := os.ReadDir(resolved)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %s: %v", ErrInvalidPath, path, err)
	}
	entries := make([]Entry, 0, len(dirents))
	for _, dirent := range dirents {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		name := dirent.Name()
		if name == ".git" || dirent.Type()&os.ModeSymlink != 0 {
			continue
		}
		if !showHidden && strings.HasPrefix(name, ".") {
			continue
		}
		isDir := dirent.IsDir()
		if !isDir && dirent.Type() == 0 {
			if childInfo, infoErr := dirent.Info(); infoErr == nil {
				isDir = childInfo.IsDir()
			}
		}
		if !isDir {
			continue
		}
		childPath := filepath.Join(resolved, name)
		entries = append(entries, Entry{
			Name: name, Path: childPath, HasGit: hasGitEntry(childPath),
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		left := strings.ToLower(entries[i].Name)
		right := strings.ToLower(entries[j].Name)
		if left == right {
			return entries[i].Name < entries[j].Name
		}
		return left < right
	})
	truncated := false
	if len(entries) > maxEntries {
		entries = entries[:maxEntries]
		truncated = true
	}
	parent := ""
	if dir := filepath.Dir(resolved); dir != resolved {
		parent = dir
	}
	return Result{
		Path: resolved, Parent: parent, Home: home,
		Entries: entries, Truncated: truncated,
	}, nil
}

func (b *Browser) home() (string, error) {
	if b.HomeDir == nil {
		return "", errors.New("hostfs: home is not configured")
	}
	home, err := b.HomeDir()
	if err != nil {
		return "", err
	}
	home = filepath.Clean(home)
	if home == "" || !filepath.IsAbs(home) {
		return "", errors.New("hostfs: home is not absolute")
	}
	return home, nil
}

func cleanPath(path string) (string, error) {
	if len(path) > maxPathBytes || strings.IndexByte(path, 0) >= 0 || !filepath.IsAbs(path) {
		return "", fmt.Errorf("%w: path must be an absolute path", ErrInvalidPath)
	}
	return filepath.Clean(path), nil
}

func hasGitEntry(dir string) bool {
	_, err := os.Lstat(filepath.Join(dir, ".git"))
	return err == nil
}
