package workspace

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
)

type indexEntry struct {
	path  string
	isDir bool
}

type indexDir struct {
	entries []indexEntry
}

// fileIndexSnapshot is an immutable view of one indexed worktree variant.
// Refreshes build a new snapshot (or clone) and publish it atomically.
type fileIndexSnapshot struct {
	dirs            map[string]indexDir
	files           map[string]struct{}
	paths           []string
	truncated       bool
	cursor          uint64
	builtAt         time.Time
	revision        string
	includeIgnored  bool
	includeDotfiles bool
}

func (s *fileIndexSnapshot) clone() *fileIndexSnapshot {
	dirs := make(map[string]indexDir, len(s.dirs))
	for dir, value := range s.dirs {
		entries := make([]indexEntry, len(value.entries))
		copy(entries, value.entries)
		dirs[dir] = indexDir{entries: entries}
	}
	files := make(map[string]struct{}, len(s.files))
	for path := range s.files {
		files[path] = struct{}{}
	}
	return &fileIndexSnapshot{
		dirs:            dirs,
		files:           files,
		truncated:       s.truncated,
		cursor:          s.cursor,
		builtAt:         s.builtAt,
		revision:        s.revision,
		includeIgnored:  s.includeIgnored,
		includeDotfiles: s.includeDotfiles,
	}
}

func (s *fileIndexSnapshot) finish(builtAt time.Time, revision string) {
	paths := make([]string, 0, len(s.files))
	for path := range s.files {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	s.paths = paths
	s.builtAt = builtAt
	s.revision = revision
}

func fileIndexParent(path string) string {
	if index := strings.LastIndexByte(path, '/'); index >= 0 {
		return path[:index]
	}
	return ""
}

func fileIndexBase(path string) string {
	if index := strings.LastIndexByte(path, '/'); index >= 0 {
		return path[index+1:]
	}
	return path
}

func fileIndexOptions(key fileIndexKey) fsx.ListOptions {
	return fsx.ListOptions{
		IncludeIgnored:  key.includeIgnored,
		IncludeDotfiles: key.includeDotfiles,
		OmitMetadata:    true,
	}
}

func walkFileIndexSnapshot(
	ctx context.Context,
	handle *fsx.Workspace,
	opts fsx.ListOptions,
) (*fileIndexSnapshot, error) {
	snapshot := &fileIndexSnapshot{
		dirs:            map[string]indexDir{"": {}},
		files:           map[string]struct{}{},
		includeIgnored:  opts.IncludeIgnored,
		includeDotfiles: opts.IncludeDotfiles,
	}
	queue := []string{""}
	knownDirs := map[string]struct{}{"": {}}
	for len(queue) > 0 && len(snapshot.files) < fileIndexFileLimit {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		count := min(fileIndexConcurrency, len(queue))
		batch := queue[:count]
		queue = queue[count:]
		listings := make([]fsx.Listing, count)
		errs := make([]error, count)
		done := make(chan struct{}, count)
		for index, dir := range batch {
			go func(index int, dir string) {
				listings[index], errs[index] = handle.ListPage(ctx, dir, opts)
				done <- struct{}{}
			}(index, dir)
		}
		for range batch {
			<-done
		}
		stop := false
		for index, dir := range batch {
			if errs[index] != nil {
				snapshot.dirs[dir] = indexDir{}
				continue
			}
			listing := listings[index]
			if listing.Truncated {
				snapshot.truncated = true
			}
			entries := make([]indexEntry, 0, len(listing.Entries))
			for _, entry := range listing.Entries {
				if entry.Kind == fsx.KindDirectory {
					if fileIndexSkipDirs[entry.Name] {
						continue
					}
					entries = append(entries, indexEntry{path: entry.Path, isDir: true})
					if _, seen := knownDirs[entry.Path]; seen {
						continue
					}
					if len(knownDirs) >= fileIndexDirLimit {
						snapshot.truncated = true
						continue
					}
					knownDirs[entry.Path] = struct{}{}
					queue = append(queue, entry.Path)
					continue
				}
				if len(snapshot.files) >= fileIndexFileLimit {
					snapshot.truncated = true
					stop = true
					break
				}
				entries = append(entries, indexEntry{path: entry.Path})
				snapshot.files[entry.Path] = struct{}{}
			}
			snapshot.dirs[dir] = indexDir{entries: entries}
			if stop {
				queue = nil
				break
			}
		}
	}
	return snapshot, nil
}

// applyChanges patches a cloned snapshot for the given invalidation paths.
// It returns rebuild=true when the caller must rebuild from scratch (root
// invalidation, .gitignore change, or paths that cannot be reconciled).
func (s *fileIndexSnapshot) applyChanges(
	ctx context.Context,
	handle *fsx.Workspace,
	opts fsx.ListOptions,
	changed []string,
) (rebuild bool, err error) {
	if len(changed) == 0 {
		return false, nil
	}
	for _, path := range changed {
		if path == "" || fileIndexBase(path) == ".gitignore" {
			return true, nil
		}
	}
	// Callers pass a clone (refresh) or a freshly built snapshot (build), so
	// patching the receiver in place is safe.
	next := s
	dirty := map[string]struct{}{}
	resets := map[string]struct{}{}
	for _, path := range changed {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		parent := fileIndexParent(path)
		if _, ok := next.dirs[parent]; ok {
			dirty[parent] = struct{}{}
		} else {
			// A new nested directory may come from a creation event whose
			// parent is not indexed yet. Relist the nearest indexed ancestor
			// so visibility and skip rules stay authoritative.
			ancestor := parent
			for {
				if _, ok := next.dirs[ancestor]; ok {
					dirty[ancestor] = struct{}{}
					break
				}
				if ancestor == "" {
					dirty[""] = struct{}{}
					break
				}
				ancestor = fileIndexParent(ancestor)
			}
		}
		if _, ok := next.dirs[path]; ok {
			resets[path] = struct{}{}
		}
	}
	for path := range resets {
		removeIndexSubtree(next, path, false)
	}
	queue := make([]string, 0, len(dirty)+len(resets))
	queued := map[string]struct{}{}
	enqueue := func(dir string) {
		if _, ok := queued[dir]; ok {
			return
		}
		queued[dir] = struct{}{}
		queue = append(queue, dir)
	}
	for dir := range dirty {
		enqueue(dir)
	}
	for dir := range resets {
		enqueue(dir)
	}
	for len(queue) > 0 {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		dir := queue[0]
		queue = queue[1:]
		listing, listErr := handle.ListPage(ctx, dir, opts)
		if listErr != nil {
			if dir == "" {
				return false, listErr
			}
			if errors.Is(listErr, fsx.ErrNotFound) || errors.Is(listErr, fsx.ErrNotDir) ||
				errors.Is(listErr, fsx.ErrInvalidArgument) {
				removeIndexSubtree(next, dir, true)
			} else {
				next.truncated = true
			}
			continue
		}
		oldDir := next.dirs[dir]
		oldChildren := map[string]struct{}{}
		for _, entry := range oldDir.entries {
			if entry.isDir {
				oldChildren[entry.path] = struct{}{}
			} else {
				delete(next.files, entry.path)
			}
		}
		newEntries := make([]indexEntry, 0, len(listing.Entries))
		newChildren := map[string]struct{}{}
		for _, entry := range listing.Entries {
			if entry.Kind == fsx.KindDirectory {
				if fileIndexSkipDirs[entry.Name] {
					continue
				}
				newEntries = append(newEntries, indexEntry{path: entry.Path, isDir: true})
				newChildren[entry.Path] = struct{}{}
				continue
			}
			if len(next.files) >= fileIndexFileLimit {
				next.truncated = true
				continue
			}
			newEntries = append(newEntries, indexEntry{path: entry.Path})
			next.files[entry.Path] = struct{}{}
		}
		if listing.Truncated {
			next.truncated = true
		}
		next.dirs[dir] = indexDir{entries: newEntries}
		for child := range oldChildren {
			if _, ok := newChildren[child]; !ok {
				removeIndexSubtree(next, child, true)
			}
		}
		for child := range newChildren {
			if _, ok := oldChildren[child]; ok {
				continue
			}
			if _, present := next.dirs[child]; present {
				enqueue(child)
				continue
			}
			if len(next.dirs) >= fileIndexDirLimit {
				next.truncated = true
				continue
			}
			enqueue(child)
		}
	}
	next.cursor = s.cursor
	return false, nil
}

// removeIndexSubtree drops cached listings and files under root. When
// removeParentEntry is true the root entry is also removed from its parent's
// child list; resetting an existing directory keeps that entry so the parent
// listing stays untouched.
func removeIndexSubtree(snapshot *fileIndexSnapshot, root string, removeParentEntry bool) {
	if root == "" {
		return
	}
	prefix := root + "/"
	for dir := range snapshot.dirs {
		if dir == root || strings.HasPrefix(dir, prefix) {
			delete(snapshot.dirs, dir)
		}
	}
	for file := range snapshot.files {
		if strings.HasPrefix(file, prefix) {
			delete(snapshot.files, file)
		}
	}
	if !removeParentEntry {
		return
	}
	parent := fileIndexParent(root)
	parentDir, ok := snapshot.dirs[parent]
	if !ok {
		return
	}
	filtered := parentDir.entries[:0]
	for _, entry := range parentDir.entries {
		if entry.path != root || !entry.isDir {
			filtered = append(filtered, entry)
		}
	}
	parentDir.entries = filtered
	snapshot.dirs[parent] = parentDir
}
