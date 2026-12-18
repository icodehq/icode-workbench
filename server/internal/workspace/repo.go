package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// AddRepositoryRequest registers a repository's primary checkout.
type AddRepositoryRequest struct {
	Path          string
	Name          string
	DefaultBranch string
}

// AddRepository registers an existing non-bare repository. It never mutates
// Git state.
func (s *Service) AddRepository(ctx context.Context, req AddRepositoryRequest) (Repository, error) {
	if ctx == nil {
		return Repository{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	path, err := cleanExistingDir(req.Path)
	if err != nil {
		return Repository{}, err
	}
	engineRepo, err := s.git.OpenRepository(ctx, path)
	if err != nil {
		return Repository{}, mapRepoOpenError(err)
	}
	if engineRepo.Bare() {
		return Repository{}, ErrRepoBare
	}
	if !samePathKey(path, engineRepo.Root()) {
		return Repository{}, fmt.Errorf("%w: %s", ErrRepoNotPrimary, path)
	}
	primaryPath, err := engineRepo.PrimaryWorktree(ctx)
	if err != nil {
		return Repository{}, mapRepoOpenError(err)
	}
	if !samePathKey(path, primaryPath) {
		return Repository{}, fmt.Errorf("%w: %s", ErrRepoNotPrimary, path)
	}
	checkout, err := s.git.OpenWorktree(ctx, path)
	if err != nil {
		return Repository{}, mapRepoOpenError(err)
	}
	head, err := checkout.Head(ctx)
	if err != nil {
		return Repository{}, mapRepoOpenError(err)
	}
	if head.Unborn || head.OID == "" {
		return Repository{}, fmt.Errorf("%w: %s", ErrRepoEmpty, path)
	}

	defaultBranch := req.DefaultBranch
	if defaultBranch == "" {
		if head.Detached || head.Branch == "" {
			return Repository{}, fmt.Errorf("%w: specify the default branch", ErrRepoDetached)
		}
		defaultBranch = head.Branch
	}
	if err := engineRepo.CheckRefFormat(ctx, defaultBranch, false); err != nil {
		return Repository{}, fmt.Errorf("%w: invalid default branch %q", ErrInvalidRequest, defaultBranch)
	}
	if _, err := engineRepo.ResolveRef(ctx, "refs/heads/"+defaultBranch); err != nil {
		if errors.Is(err, gitx.ErrRefNotFound) {
			return Repository{}, fmt.Errorf("%w: %s", ErrBranchNotFound, defaultBranch)
		}
		return Repository{}, err
	}

	name := req.Name
	if name == "" {
		name = filepath.Base(path)
	}
	name, err = validateRepoName(name)
	if err != nil {
		return Repository{}, err
	}

	now := s.now()
	repo := hostdata.Repository{
		ID:            newID("repo_"),
		Path:          path,
		PathKey:       hostdata.PathKey(path),
		Name:          name,
		DefaultBranch: defaultBranch,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	branch := head.Branch
	state := hostdata.WorktreeStateReady
	detail := ""
	if head.Detached {
		branch = ""
		state = hostdata.WorktreeStateInconsistent
		detail = "HEAD is detached; checkout a branch to enable sessions"
	}
	primary := hostdata.Worktree{
		ID:          newID("wt_"),
		RepoID:      repo.ID,
		Kind:        hostdata.WorktreeKindPrimary,
		Path:        path,
		PathKey:     repo.PathKey,
		Branch:      branch,
		BaseRef:     defaultBranch,
		BaseOID:     head.OID,
		State:       state,
		StateDetail: detail,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.store.WithTx(ctx, func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(ctx, repo, primary)
	}); err != nil {
		if errors.Is(err, hostdata.ErrConflict) {
			return Repository{}, fmt.Errorf("%w: %s", ErrRepoExists, path)
		}
		return Repository{}, err
	}
	s.publishRepoChanged(repo.ID)
	return repositoryView(repo), nil
}

// ListRepositories returns every registered repository.
func (s *Service) ListRepositories(ctx context.Context) ([]Repository, error) {
	repos, err := s.store.Repositories().List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Repository, 0, len(repos))
	for _, repo := range repos {
		out = append(out, repositoryView(repo))
	}
	return out, nil
}

// GetRepository returns one repository.
func (s *Service) GetRepository(ctx context.Context, id string) (Repository, error) {
	repo, err := s.store.Repositories().Get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Repository{}, repoNotFound(id)
		}
		return Repository{}, err
	}
	return repositoryView(repo), nil
}

// UpdateRepository changes a repository's display name.
func (s *Service) UpdateRepository(ctx context.Context, id, name string) (Repository, error) {
	name, err := validateRepoName(name)
	if err != nil {
		return Repository{}, err
	}
	if err := s.store.Repositories().UpdateName(ctx, id, name, s.now()); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Repository{}, repoNotFound(id)
		}
		return Repository{}, err
	}
	updated, err := s.GetRepository(ctx, id)
	if err != nil {
		return Repository{}, err
	}
	s.publishRepoChanged(id)
	return updated, nil
}

// ListBranches returns local branches, and remote-tracking branches when
// includeRemotes is set. Symbolic refs such as origin/HEAD are omitted by gitx.
func (s *Service) ListBranches(ctx context.Context, repoID string, includeRemotes bool) ([]Branch, error) {
	repo, err := s.GetRepository(ctx, repoID)
	if err != nil {
		return nil, err
	}
	if !repo.Available {
		return nil, fmt.Errorf("%w: %s", ErrRepoUnavailable, repo.Problem)
	}
	if repo.Preparation != nil && repo.Preparation.State != "ready" {
		return nil, fmt.Errorf("%w: %s", ErrRepoNotReady, repo.Preparation.State)
	}
	engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
	if err != nil {
		return nil, mapRepoOpenError(err)
	}
	refs, err := engineRepo.Refs(ctx, gitx.RefsOptions{IncludeRemotes: includeRemotes})
	if err != nil {
		return nil, err
	}
	out := make([]Branch, 0, len(refs))
	for _, ref := range refs {
		out = append(out, Branch{
			Name: ref.Name, FullName: ref.FullName, OID: ref.OID,
			Head: ref.Head, Local: ref.Local,
		})
	}
	return out, nil
}

func repositoryView(repo hostdata.Repository) Repository {
	view := Repository{
		ID: repo.ID, Path: repo.Path, PathKey: repo.PathKey, Name: repo.Name,
		DefaultBranch: repo.DefaultBranch, CreatedAt: repo.CreatedAt,
		UpdatedAt: repo.UpdatedAt, Available: true,
	}
	if repo.Preparation != nil {
		view.Preparation = &PreparationView{
			State:     string(repo.Preparation.State),
			Phase:     repo.Preparation.Phase,
			Detail:    repo.Preparation.Detail,
			ErrorCode: repo.Preparation.ErrorCode,
			Error:     repo.Preparation.ErrorMessage,
			Attempts:  repo.Preparation.Attempts,
		}
	}
	info, err := os.Stat(repo.Path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		view.Available = false
		view.Problem = "repository path is missing"
	case err != nil:
		view.Available = false
		view.Problem = "repository path is unavailable"
	case !info.IsDir():
		view.Available = false
		view.Problem = "repository path is not a directory"
	}
	return view
}

func mapRepoOpenError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, gitx.ErrGitUnavailable), errors.Is(err, gitx.ErrUnsupportedGit):
		return fmt.Errorf("%w: %v", ErrGitUnavailable, err)
	case errors.Is(err, gitx.ErrBareRepository):
		return ErrRepoBare
	case errors.Is(err, gitx.ErrNotRepository):
		return fmt.Errorf("%w: %v", ErrRepoNotGit, err)
	default:
		return err
	}
}
