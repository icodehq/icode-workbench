package workspace

import (
	"context"
	"fmt"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
)

// FileWatch is one long-lived worktree watch. Closing it releases both the
// subscription and the workspace handle that owns it.
type FileWatch struct {
	workspace    *fsx.Workspace
	subscription *fsx.Subscription
}

// WatchFiles starts a shallow watch over the given worktree-relative roots.
// An empty root list watches the worktree root. The caller owns Close.
func (s *Service) WatchFiles(ctx context.Context, worktreeID string, roots []string) (*FileWatch, error) {
	if ctx == nil {
		return nil, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return nil, err
	}
	subscription, err := handle.Watch(fsx.WatchOptions{Roots: roots})
	if err != nil {
		_ = handle.Close()
		return nil, err
	}
	return &FileWatch{workspace: handle, subscription: subscription}, nil
}

func (w *FileWatch) Events() <-chan fsx.ChangeBatch { return w.subscription.Events() }

func (w *FileWatch) Mode() string { return w.subscription.Mode().String() }

func (w *FileWatch) UpdateRoots(roots []string) (fsx.RootUpdate, error) {
	return w.subscription.UpdateRoots(roots)
}

func (w *FileWatch) Err() error { return w.subscription.Err() }

func (w *FileWatch) Close() error {
	if w == nil {
		return nil
	}
	var err error
	if w.subscription != nil {
		err = w.subscription.Close()
	}
	if w.workspace != nil {
		if closeErr := w.workspace.Close(); err == nil {
			err = closeErr
		}
	}
	return err
}
