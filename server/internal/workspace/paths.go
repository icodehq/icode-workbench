package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func samePath(a, b string) bool {
	a = filepath.Clean(a)
	b = filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

func samePathKey(a, b string) bool {
	return hostdata.PathKey(a) == hostdata.PathKey(b)
}

func managedWorktreePath(root, repoID, worktreeID string) string {
	return filepath.Join(filepath.Clean(root), repoID, worktreeID)
}

func managedPath(root, path string) error {
	root = filepath.Clean(root)
	path = filepath.Clean(path)
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("%w: path is outside the managed worktree root", ErrWorktreeInconsistent)
	}
	return nil
}

func cleanExistingDir(path string) (string, error) {
	if path == "" || strings.IndexByte(path, 0) >= 0 || !filepath.IsAbs(path) {
		return "", fmt.Errorf("%w: path must be absolute", ErrInvalidRequest)
	}
	path = filepath.Clean(path)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("%w: %s", ErrRepoUnavailable, path)
	}
	if err != nil {
		return "", fmt.Errorf("%w: %s: %v", ErrRepoUnavailable, path, err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%w: path is a symlink", ErrInvalidRequest)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%w: path is not a directory", ErrInvalidRequest)
	}
	return path, nil
}

func branchAvailable(ctx context.Context, repo *gitx.Repository, branch string) error {
	if err := repo.CheckRefFormat(ctx, branch, false); err != nil {
		return fmt.Errorf("%w: invalid branch %q", ErrInvalidRequest, branch)
	}
	if _, err := repo.ResolveRef(ctx, "refs/heads/"+branch); err == nil {
		return fmt.Errorf("%w: branch %q", ErrBranchExists, branch)
	} else if !errors.Is(err, gitx.ErrRefNotFound) {
		return err
	}
	return nil
}

func validateRepoName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", fmt.Errorf("%w: repository name is required", ErrInvalidRequest)
	}
	if len([]rune(name)) > 120 {
		return "", fmt.Errorf("%w: repository name is too long", ErrInvalidRequest)
	}
	return name, nil
}
