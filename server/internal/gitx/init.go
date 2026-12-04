package gitx

import (
	"context"
	"fmt"
	"path/filepath"
)

// Init creates a repository in dir. It is idempotent: Git accepts an existing
// repository, which lets a resumed preparation retry safely.
func (e *Engine) Init(ctx context.Context, dir string) error {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	info, err := e.opts.Host.Stat(abs)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("%w: %s is not a directory", ErrInvalidArgument, dir)
	}
	_, err = e.run(ctx, abs, e.cmd(ClassMutate, "init", "init", "-q"))
	return err
}
