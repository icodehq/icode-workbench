package workspace

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
)

// SearchFiles runs a bounded text search inside one ready worktree.
func (s *Service) SearchFiles(ctx context.Context, worktreeID string, opts fsx.SearchOptions) (fsx.SearchResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.SearchResult{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.SearchResult{}, err
	}
	defer handle.Close()
	return handle.Search(ctx, opts)
}

// ReplaceFiles performs literal replacements over displayed paths.
func (s *Service) ReplaceFiles(ctx context.Context, worktreeID string, opts fsx.ReplaceOptions) (fsx.ReplaceResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.ReplaceResult{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.ReplaceResult{}, err
	}
	defer handle.Close()
	return handle.Replace(ctx, opts)
}
