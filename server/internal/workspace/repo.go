package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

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

// UpdateRepositoryRequest changes a repository's display name and/or default
// branch. At least one field must be set; unset fields are left unchanged.
type UpdateRepositoryRequest struct {
	Name          *string
	DefaultBranch *string
}

// UpdateRepository updates a repository's display name and/or default branch.
// The default branch is validated against local branches and remote-tracking
// branches when it is provided; name-only updates do not touch or revalidate
// an existing default branch.
func (s *Service) UpdateRepository(ctx context.Context, id string, req UpdateRepositoryRequest) (Repository, error) {
	if ctx == nil {
		return Repository{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if req.Name == nil && req.DefaultBranch == nil {
		return Repository{}, fmt.Errorf("%w: repository name or default branch is required", ErrInvalidRequest)
	}
	var name string
	if req.Name != nil {
		validated, err := validateRepoName(*req.Name)
		if err != nil {
			return Repository{}, err
		}
		name = validated
	}
	var defaultBranch string
	if req.DefaultBranch != nil {
		defaultBranch = strings.TrimSpace(*req.DefaultBranch)
		if defaultBranch == "" {
			return Repository{}, fmt.Errorf("%w: default branch is required", ErrInvalidRequest)
		}
	}
	repo, err := s.GetRepository(ctx, id)
	if err != nil {
		return Repository{}, err
	}
	if req.DefaultBranch != nil {
		if err := s.validateDefaultBranch(ctx, repo, defaultBranch); err != nil {
			return Repository{}, err
		}
	}
	now := s.now()
	if err := s.store.WithTx(ctx, func(tx *hostdata.Tx) error {
		if req.Name != nil {
			if err := tx.Repositories().UpdateName(ctx, id, name, now); err != nil {
				return err
			}
		}
		if req.DefaultBranch != nil {
			if err := tx.Repositories().UpdateDefaultBranch(ctx, id, defaultBranch, now); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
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

// validateDefaultBranch accepts a branch that exists locally or as a
// remote-tracking branch. Remote refs match by full ref, short ref name
// ("origin/main"), or the branch name with the remote prefix stripped.
func (s *Service) validateDefaultBranch(ctx context.Context, repo Repository, branch string) error {
	if !repo.Available {
		return fmt.Errorf("%w: %s", ErrRepoUnavailable, repo.Problem)
	}
	if repo.Preparation != nil && repo.Preparation.State != "ready" {
		return fmt.Errorf("%w: %s", ErrRepoNotReady, repo.Preparation.State)
	}
	engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
	if err != nil {
		return mapRepoOpenError(err)
	}
	if err := engineRepo.CheckRefFormat(ctx, branch, false); err != nil {
		return fmt.Errorf("%w: invalid default branch %q", ErrInvalidRequest, branch)
	}
	refs, err := engineRepo.Refs(ctx, gitx.RefsOptions{IncludeRemotes: true})
	if err != nil {
		return err
	}
	for _, ref := range refs {
		if ref.Local {
			if ref.Name == branch || ref.FullName == branch {
				return nil
			}
			continue
		}
		if ref.Name == branch || ref.FullName == branch || remoteBranchName(ref.Name) == branch {
			return nil
		}
	}
	return fmt.Errorf("%w: %s", ErrBranchNotFound, branch)
}

func remoteBranchName(name string) string {
	if slash := strings.IndexByte(name, '/'); slash >= 0 {
		return name[slash+1:]
	}
	return name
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
