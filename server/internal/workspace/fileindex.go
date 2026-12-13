package workspace

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
)

const (
	fileIndexLimit       = 5000
	fileIndexConcurrency = 4
	fileIndexTTL         = 30 * time.Second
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

// FileIndex is a bounded recursive file listing for the composer and quick open.
type FileIndex struct {
	Paths     []string
	Truncated bool
	BuiltAt   int64
}

type fileIndexEntry struct {
	index    FileIndex
	cachedAt time.Time
}

// FileIndex walks the worktree once and caches the result per worktree.
func (s *Service) FileIndex(ctx context.Context, worktreeID string) (FileIndex, error) {
	if ctx == nil {
		return FileIndex{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return FileIndex{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	s.fileIndexMu.Lock()
	if entry, ok := s.fileIndexes[worktreeID]; ok && time.Since(entry.cachedAt) < fileIndexTTL {
		index := entry.index
		s.fileIndexMu.Unlock()
		return index, nil
	}
	s.fileIndexMu.Unlock()

	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return FileIndex{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return FileIndex{}, err
	}
	defer handle.Close()

	paths, truncated, err := walkFileIndex(ctx, handle)
	if err != nil {
		return FileIndex{}, err
	}
	index := FileIndex{Paths: paths, Truncated: truncated, BuiltAt: time.Now().UnixMilli()}
	s.fileIndexMu.Lock()
	if s.fileIndexes == nil {
		s.fileIndexes = make(map[string]fileIndexEntry)
	}
	s.fileIndexes[worktreeID] = fileIndexEntry{index: index, cachedAt: time.Now()}
	s.fileIndexMu.Unlock()
	return index, nil
}

func (s *Service) invalidateFileIndex(worktreeID string) {
	s.fileIndexMu.Lock()
	delete(s.fileIndexes, worktreeID)
	s.fileIndexMu.Unlock()
}

func walkFileIndex(ctx context.Context, handle *fsx.Workspace) ([]string, bool, error) {
	paths := make([]string, 0, 512)
	visited := map[string]bool{"": true}
	queue := []string{""}
	truncated := false
	for len(queue) > 0 && len(paths) < fileIndexLimit {
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		count := min(fileIndexConcurrency, len(queue))
		batch := queue[:count]
		queue = queue[count:]
		listings := make([]fsx.Listing, count)
		errs := make([]error, count)
		var wg sync.WaitGroup
		for index, dir := range batch {
			wg.Add(1)
			go func(index int, dir string) {
				defer wg.Done()
				listings[index], errs[index] = handle.List(ctx, dir)
			}(index, dir)
		}
		wg.Wait()
		for index, listing := range listings {
			if errs[index] != nil {
				continue
			}
			if listing.Truncated {
				truncated = true
			}
			for _, entry := range listing.Entries {
				if entry.Kind == fsx.KindDirectory {
					if fileIndexSkipDirs[entry.Name] || visited[entry.Path] {
						continue
					}
					visited[entry.Path] = true
					queue = append(queue, entry.Path)
					continue
				}
				paths = append(paths, entry.Path)
				if len(paths) >= fileIndexLimit {
					truncated = true
					break
				}
			}
			if len(paths) >= fileIndexLimit {
				break
			}
		}
	}
	return paths, truncated, nil
}
