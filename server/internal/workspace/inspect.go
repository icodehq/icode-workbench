package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

// Inspection kinds returned by InspectPath.
const (
	InspectRepository = "repository"
	InspectUnborn     = "unborn"
	InspectGitless    = "gitless"
	InspectParent     = "parent"
)

const (
	maxChildRepositories = 200
	maxInspectPathBytes  = 4096
)

// IdentityState is the effective Git author identity for a folder without a
// commit.
type IdentityState struct {
	Configured bool
	Name       string
	Email      string
}

// PathCandidate is a repository found directly inside a parent folder.
type PathCandidate struct {
	Path        string
	DisplayName string
}

// Inspection classifies a candidate folder and reports what the client can do
// with it.
type Inspection struct {
	Kind          string
	Path          string
	Root          string
	CurrentBranch string
	HasCommit     bool
	Detached      bool
	Repositories  []PathCandidate
	Identity      IdentityState
	CanInitialize bool
	BlockedReason string
}

// InspectPath classifies a folder on the host. It never mutates Git state.
func (s *Service) InspectPath(ctx context.Context, path string) (Inspection, error) {
	if ctx == nil {
		return Inspection{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	cleaned, err := cleanInspectPath(path)
	if err != nil {
		return Inspection{}, err
	}

	engineRepo, openErr := s.git.OpenRepository(ctx, cleaned)
	if openErr == nil {
		if engineRepo.Bare() {
			return Inspection{}, ErrRepoBare
		}
		return s.inspectRepository(ctx, cleaned, engineRepo)
	}
	if !errors.Is(openErr, gitx.ErrNotRepository) {
		return Inspection{}, mapRepoOpenError(openErr)
	}

	if hasGitEntry(cleaned) {
		return Inspection{}, fmt.Errorf("%w: %s contains a .git entry that Git cannot open",
			ErrRepoNotGit, cleaned)
	}
	children, err := childRepositories(cleaned)
	if err != nil {
		return Inspection{}, err
	}
	if len(children) > 0 {
		return Inspection{
			Kind:          InspectParent,
			Path:          cleaned,
			Repositories:  children,
			BlockedReason: "This folder contains Git repositories. Choose one of them instead.",
		}, nil
	}
	return s.inspectGitless(ctx, cleaned)
}

func (s *Service) inspectRepository(
	ctx context.Context,
	path string,
	engineRepo *gitx.Repository,
) (Inspection, error) {
	checkout, err := s.git.OpenWorktree(ctx, path)
	if err != nil {
		return Inspection{}, mapRepoOpenError(err)
	}
	head, err := checkout.Head(ctx)
	if err != nil {
		return Inspection{}, mapRepoOpenError(err)
	}
	kind := InspectRepository
	if head.Unborn || head.OID == "" {
		kind = InspectUnborn
	}
	inspection := Inspection{
		Kind:          kind,
		Path:          path,
		Root:          engineRepo.Root(),
		CurrentBranch: head.Branch,
		HasCommit:     !head.Unborn && head.OID != "",
		Detached:      head.Detached,
	}
	if kind == InspectUnborn {
		identity, err := s.readIdentity(ctx, path)
		if err != nil {
			return Inspection{}, err
		}
		inspection.Identity = identity
		writable := dirWritable(path)
		protected := protectedInitPath(path)
		inspection.CanInitialize = writable && !protected
		switch {
		case protected:
			inspection.BlockedReason = "iCode will not initialize a filesystem root or home directory."
		case !writable:
			inspection.BlockedReason = "This folder is not writable."
		}
	}
	return inspection, nil
}

func (s *Service) inspectGitless(ctx context.Context, path string) (Inspection, error) {
	identity, err := s.readIdentity(ctx, path)
	if err != nil {
		return Inspection{}, err
	}
	writable := dirWritable(path)
	protected := protectedInitPath(path)
	inspection := Inspection{
		Kind:     InspectGitless,
		Path:     path,
		Identity: identity,
	}
	inspection.CanInitialize = writable && !protected
	switch {
	case protected:
		inspection.BlockedReason = "iCode will not initialize a filesystem root or home directory."
	case !writable:
		inspection.BlockedReason = "This folder is not writable."
	}
	return inspection, nil
}

func (s *Service) readIdentity(ctx context.Context, dir string) (IdentityState, error) {
	name, hasName, err := s.git.ConfigGet(ctx, dir, "user.name")
	if err != nil {
		return IdentityState{}, mapRepoOpenError(err)
	}
	email, hasEmail, err := s.git.ConfigGet(ctx, dir, "user.email")
	if err != nil {
		return IdentityState{}, mapRepoOpenError(err)
	}
	name = strings.TrimSpace(name)
	email = strings.TrimSpace(email)
	return IdentityState{
		Configured: hasName && hasEmail && name != "" && email != "",
		Name:       name,
		Email:      email,
	}, nil
}

func cleanInspectPath(path string) (string, error) {
	if path == "" || len(path) > maxInspectPathBytes || strings.IndexByte(path, 0) >= 0 ||
		!filepath.IsAbs(path) {
		return "", fmt.Errorf("%w: path must be an absolute path", ErrInvalidRequest)
	}
	cleaned := filepath.Clean(path)
	info, err := os.Lstat(cleaned)
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("%w: %s", ErrPathNotFound, cleaned)
	}
	if err != nil {
		return "", fmt.Errorf("%w: %s: %v", ErrInvalidRequest, cleaned, err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%w: path is a symlink", ErrInvalidRequest)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%w: %s", ErrNotDirectory, cleaned)
	}
	return cleaned, nil
}

func hasGitEntry(dir string) bool {
	_, err := os.Lstat(filepath.Join(dir, ".git"))
	return err == nil
}

func childRepositories(dir string) ([]PathCandidate, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %v", ErrInvalidRequest, dir, err)
	}
	candidates := make([]PathCandidate, 0, len(entries))
	for _, entry := range entries {
		if len(candidates) >= maxChildRepositories {
			break
		}
		if !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		child := filepath.Join(dir, entry.Name())
		if !hasGitEntry(child) {
			continue
		}
		candidates = append(candidates, PathCandidate{
			Path:        child,
			DisplayName: entry.Name(),
		})
	}
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].DisplayName < candidates[j].DisplayName
	})
	return candidates, nil
}

func dirWritable(dir string) bool {
	file, err := os.CreateTemp(dir, ".icode-write-probe-*")
	if err != nil {
		return false
	}
	name := file.Name()
	_ = file.Close()
	_ = os.Remove(name)
	return true
}

func protectedInitPath(path string) bool {
	cleaned := filepath.Clean(path)
	if volume := filepath.VolumeName(cleaned); volume != "" &&
		cleaned == volume+string(filepath.Separator) {
		return true
	}
	if home, err := os.UserHomeDir(); err == nil && samePathKey(cleaned, home) {
		return true
	}
	if runtime.GOOS == "windows" {
		return false
	}
	switch cleaned {
	case string(filepath.Separator), "/home", "/root", "/mnt":
		return true
	}
	if filepath.Dir(cleaned) == "/mnt" {
		return true
	}
	return false
}
