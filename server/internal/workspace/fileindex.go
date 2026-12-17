package workspace

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
)

const (
	fileIndexFileLimit     = 20000
	fileIndexDirLimit      = 2000
	fileIndexConcurrency   = 4
	fileIndexTTL           = 30 * time.Second
	fileIndexLegacyLimit   = 5000
	fileIndexQueryLimit    = 500
	fileIndexQueryMaxLimit = 1000
	maxFileIndexEntries    = 8
)

var fileIndexSkipDirs = map[string]bool{
	"node_modules": true,
	"dist":         true,
	"out":          true,
	"build":        true,
	".next":        true,
	".turbo":       true,
	"target":       true,
	".venv":        true,
	"__pycache__":  true,
}

// FileIndexRequest describes one file index read. Query empty returns the
// legacy flat index; otherwise the host filters in memory and returns matches.
type FileIndexRequest struct {
	IncludeIgnored  bool
	IncludeDotfiles bool
	Query           string
	Scope           string
	Limit           int
	Force           bool
}

// FileIndex is a bounded recursive file listing for the composer, quick open,
// and the Files filter. Total counts all matches before Limit; Truncated is
// true when the index or the returned page is incomplete.
type FileIndex struct {
	Paths          []string
	Total          int
	Truncated      bool
	IndexTruncated bool
	Filtered       bool
	Revision       string
	BuiltAt        int64
}

type fileIndexKey struct {
	worktreeID      string
	includeIgnored  bool
	includeDotfiles bool
}

type fileIndexEntry struct {
	key      fileIndexKey
	handle   *fsx.Workspace
	refs     int
	dropped  bool
	mu       sync.Mutex
	snapshot *fileIndexSnapshot
	lastUsed time.Time
}

// FileIndex returns a cached recursive index for one worktree. Mutations and
// watcher events patch only affected directories; a TTL bounds unobserved
// external changes.
func (s *Service) FileIndex(ctx context.Context, worktreeID string, req FileIndexRequest) (FileIndex, error) {
	if ctx == nil {
		return FileIndex{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return FileIndex{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	if req.Limit < 0 {
		return FileIndex{}, fmt.Errorf("%w: file index limit must not be negative", ErrInvalidRequest)
	}
	scopePrefix, err := normalizeFileIndexScope(req.Scope)
	if err != nil {
		return FileIndex{}, err
	}
	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return FileIndex{}, err
	}

	key := fileIndexKey{
		worktreeID:      worktree.ID,
		includeIgnored:  req.IncludeIgnored,
		includeDotfiles: req.IncludeDotfiles,
	}
	entry, err := s.acquireFileIndexEntry(key, worktree.Path)
	if err != nil {
		return FileIndex{}, err
	}
	defer s.releaseFileIndexEntry(entry)
	entry.mu.Lock()
	snapshot, err := s.refreshFileIndex(ctx, entry, req.Force)
	entry.mu.Unlock()
	if err != nil {
		return FileIndex{}, err
	}
	return buildFileIndexResult(snapshot, req, scopePrefix), nil
}

// acquireFileIndexEntry returns a pinned index entry. Each entry keeps one
// dedicated fsx handle open so its directory-cache change log survives between
// requests, even when no file watcher subscription is active.
func (s *Service) acquireFileIndexEntry(key fileIndexKey, root string) (*fileIndexEntry, error) {
	for {
		s.fileIndexMu.Lock()
		if entry, ok := s.fileIndexes[key]; ok {
			entry.refs++
			entry.lastUsed = s.now()
			s.fileIndexMu.Unlock()
			return entry, nil
		}
		s.fileIndexMu.Unlock()

		handle, err := s.files.Open(root)
		if err != nil {
			return nil, err
		}

		s.fileIndexMu.Lock()
		if _, ok := s.fileIndexes[key]; ok {
			s.fileIndexMu.Unlock()
			_ = handle.Close()
			continue
		}
		if s.fileIndexes == nil {
			s.fileIndexes = make(map[fileIndexKey]*fileIndexEntry)
		}
		var closeNow []*fsx.Workspace
		for len(s.fileIndexes) >= maxFileIndexEntries {
			var oldestKey fileIndexKey
			var oldest *fileIndexEntry
			for candidateKey, candidate := range s.fileIndexes {
				if oldest == nil ||
					(candidate.refs == 0 && oldest.refs > 0) ||
					(candidate.refs == oldest.refs && candidate.lastUsed.Before(oldest.lastUsed)) {
					oldestKey = candidateKey
					oldest = candidate
				}
			}
			if oldest == nil {
				break
			}
			delete(s.fileIndexes, oldestKey)
			oldest.dropped = true
			if oldest.refs == 0 {
				closeNow = append(closeNow, oldest.handle)
				oldest.handle = nil
			}
		}
		entry := &fileIndexEntry{key: key, handle: handle, refs: 1, lastUsed: s.now()}
		s.fileIndexes[key] = entry
		s.fileIndexMu.Unlock()
		for _, stale := range closeNow {
			_ = stale.Close()
		}
		return entry, nil
	}
}

func (s *Service) releaseFileIndexEntry(entry *fileIndexEntry) {
	s.fileIndexMu.Lock()
	entry.refs--
	var closeNow *fsx.Workspace
	if entry.refs == 0 && entry.dropped {
		closeNow = entry.handle
		entry.handle = nil
	}
	s.fileIndexMu.Unlock()
	if closeNow != nil {
		_ = closeNow.Close()
	}
}

func (s *Service) nextFileIndexRevision(now time.Time) string {
	s.fileIndexMu.Lock()
	defer s.fileIndexMu.Unlock()
	s.fileIndexSeq++
	return strconv.FormatInt(now.UnixNano(), 36) + "-" + strconv.FormatUint(s.fileIndexSeq, 10)
}

func (s *Service) invalidateFileIndex(worktreeID string) {
	s.fileIndexMu.Lock()
	var closeNow []*fsx.Workspace
	for key, entry := range s.fileIndexes {
		if key.worktreeID != worktreeID {
			continue
		}
		delete(s.fileIndexes, key)
		entry.dropped = true
		if entry.refs == 0 {
			closeNow = append(closeNow, entry.handle)
			entry.handle = nil
		}
	}
	s.fileIndexMu.Unlock()
	for _, handle := range closeNow {
		_ = handle.Close()
	}
}

func (s *Service) closeFileIndexes() {
	s.fileIndexMu.Lock()
	var closeNow []*fsx.Workspace
	for key, entry := range s.fileIndexes {
		delete(s.fileIndexes, key)
		entry.dropped = true
		if entry.refs == 0 {
			closeNow = append(closeNow, entry.handle)
			entry.handle = nil
		}
	}
	s.fileIndexMu.Unlock()
	for _, handle := range closeNow {
		_ = handle.Close()
	}
}

func (s *Service) refreshFileIndex(
	ctx context.Context,
	entry *fileIndexEntry,
	force bool,
) (*fileIndexSnapshot, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	handle := entry.handle
	now := s.now()
	current := entry.snapshot
	if current != nil && !force {
		paths, reset, cursor := handle.ListCacheChangesSince(current.cursor)
		if !reset && len(paths) == 0 && now.Sub(current.builtAt) < fileIndexTTL {
			return current, nil
		}
		if !reset && now.Sub(current.builtAt) < fileIndexTTL {
			next := current.clone()
			rebuild, err := next.applyChanges(ctx, handle, entry.indexOptions(), paths)
			if err != nil {
				return nil, err
			}
			if !rebuild {
				next.cursor = cursor
				next.finish(current.builtAt, s.nextFileIndexRevision(now))
				entry.snapshot = next
				return next, nil
			}
		}
	}
	handle.RefreshIgnoreSources()
	if force {
		handle.ClearListCache()
	}
	built, err := s.buildFileIndexSnapshot(ctx, handle, entry.key)
	if err != nil {
		return nil, err
	}
	entry.snapshot = built
	return built, nil
}

func (e *fileIndexEntry) indexOptions() fsx.ListOptions {
	return fsx.ListOptions{
		IncludeIgnored:  e.key.includeIgnored,
		IncludeDotfiles: e.key.includeDotfiles,
		OmitMetadata:    true,
	}
}

func (s *Service) buildFileIndexSnapshot(
	ctx context.Context,
	handle *fsx.Workspace,
	key fileIndexKey,
) (*fileIndexSnapshot, error) {
	opts := fileIndexOptions(key)
	now := s.now()
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		cursor := handle.ListCacheCursor()
		snapshot, err := walkFileIndexSnapshot(ctx, handle, opts)
		if err != nil {
			return nil, err
		}
		paths, reset, current := handle.ListCacheChangesSince(cursor)
		if reset {
			continue
		}
		if len(paths) > 0 {
			rebuild, err := snapshot.applyChanges(ctx, handle, opts, paths)
			if err != nil {
				return nil, err
			}
			if rebuild {
				continue
			}
		}
		snapshot.cursor = current
		snapshot.finish(now, s.nextFileIndexRevision(now))
		return snapshot, nil
	}
	cursor := handle.ListCacheCursor()
	snapshot, err := walkFileIndexSnapshot(ctx, handle, opts)
	if err != nil {
		return nil, err
	}
	snapshot.cursor = cursor
	snapshot.finish(now, s.nextFileIndexRevision(now))
	return snapshot, nil
}

func buildFileIndexResult(snapshot *fileIndexSnapshot, req FileIndexRequest, scope string) FileIndex {
	nowMillis := snapshot.builtAt.UnixMilli()
	rawQuery := strings.TrimSpace(req.Query)
	if rawQuery == "" {
		paths := snapshot.paths
		limited := false
		if len(paths) > fileIndexLegacyLimit {
			paths = paths[:fileIndexLegacyLimit]
			limited = true
		}
		out := make([]string, len(paths))
		copy(out, paths)
		return FileIndex{
			Paths:          out,
			Total:          len(snapshot.paths),
			Truncated:      snapshot.truncated || limited,
			IndexTruncated: snapshot.truncated,
			Revision:       snapshot.revision,
			BuiltAt:        nowMillis,
		}
	}
	tokens := strings.Fields(strings.ToLower(rawQuery))
	prefix := ""
	if scope != "" {
		prefix = scope + "/"
	}
	limit := req.Limit
	if limit == 0 {
		limit = fileIndexQueryLimit
	}
	if limit > fileIndexQueryMaxLimit {
		limit = fileIndexQueryMaxLimit
	}
	type match struct {
		path  string
		depth int
	}
	matches := make([]match, 0, min(limit, 256))
	total := 0
	for _, path := range snapshot.paths {
		if path == "" {
			continue
		}
		relative := path
		if scope != "" {
			if !strings.HasPrefix(path, prefix) {
				continue
			}
			relative = path[len(prefix):]
			if relative == "" {
				continue
			}
		}
		lower := strings.ToLower(relative)
		matched := true
		for _, token := range tokens {
			if !strings.Contains(lower, token) {
				matched = false
				break
			}
		}
		if !matched {
			continue
		}
		total++
		matches = append(matches, match{path: path, depth: strings.Count(relative, "/")})
	}
	if len(matches) > limit {
		sort.SliceStable(matches, func(i, j int) bool {
			if matches[i].depth != matches[j].depth {
				return matches[i].depth < matches[j].depth
			}
			return matches[i].path < matches[j].path
		})
		matches = matches[:limit]
	}
	paths := make([]string, len(matches))
	for index, item := range matches {
		paths[index] = item.path
	}
	return FileIndex{
		Paths:          paths,
		Total:          total,
		Truncated:      snapshot.truncated || len(paths) < total,
		IndexTruncated: snapshot.truncated,
		Filtered:       true,
		Revision:       snapshot.revision,
		BuiltAt:        nowMillis,
	}
}

func normalizeFileIndexScope(scope string) (string, error) {
	normalized := strings.Trim(scope, "/")
	if normalized == "." {
		normalized = ""
	}
	if normalized == "" {
		return "", nil
	}
	if strings.IndexByte(normalized, 0) >= 0 {
		return "", fmt.Errorf("%w: invalid file index scope", ErrInvalidRequest)
	}
	for _, segment := range strings.Split(normalized, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return "", fmt.Errorf("%w: invalid file index scope", ErrInvalidRequest)
		}
	}
	return normalized, nil
}
