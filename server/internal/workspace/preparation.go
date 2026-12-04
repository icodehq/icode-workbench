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

// GeneratedIgnorePatterns mirrors the Electron first-commit list. These are
// dependency and cache directories that must never be walked by `git add`.
var GeneratedIgnorePatterns = []string{
	"node_modules/",
	".venv/",
	"venv/",
	"__pycache__/",
	".pytest_cache/",
	".mypy_cache/",
	".ruff_cache/",
	".tox/",
	".nox/",
	".next/",
	".nuxt/",
	".svelte-kit/",
	".turbo/",
	".cache/",
	".parcel-cache/",
	".gradle/",
}

// IdentityInput is an author identity supplied by the dialog when Git has none.
type IdentityInput struct {
	Name  string
	Email string
}

// PreparationRequest registers a folder and, when needed, starts the first
// commit in the background.
type PreparationRequest struct {
	Path          string
	Name          string
	DefaultBranch string
	Identity      *IdentityInput
}

// PreparationProgress is one progress update for a preparation monitor.
type PreparationProgress struct {
	State        string
	Phase        string
	Detail       string
	ErrorCode    string
	ErrorMessage string
	Attempts     int
}

type preparationError struct {
	code    string
	message string
}

func (e *preparationError) Error() string { return e.message }

// PrepareRepository registers an existing repository immediately, or inserts a
// preparing repository and starts its background first commit. The returned
// repository is usable as soon as its preparation reaches ready.
func (s *Service) PrepareRepository(ctx context.Context, req PreparationRequest) (Repository, error) {
	inspection, err := s.InspectPath(ctx, req.Path)
	if err != nil {
		return Repository{}, err
	}
	path := inspection.Path
	if inspection.Kind == InspectRepository && inspection.Root != "" {
		path = inspection.Root
	}
	if existing, existingErr := s.store.Repositories().GetByPathKey(ctx, hostdata.PathKey(path)); existingErr == nil {
		return repositoryView(existing), nil
	} else if !errors.Is(existingErr, hostdata.ErrNotFound) {
		return Repository{}, existingErr
	}

	switch inspection.Kind {
	case InspectRepository:
		return s.AddRepository(ctx, AddRepositoryRequest{
			Path: path, Name: req.Name, DefaultBranch: req.DefaultBranch,
		})
	case InspectParent:
		return Repository{}, fmt.Errorf("%w: %s", ErrInvalidRequest, inspection.BlockedReason)
	case InspectUnborn, InspectGitless:
	default:
		return Repository{}, fmt.Errorf("%w: unknown inspection state", ErrInvalidRequest)
	}
	if !inspection.CanInitialize {
		reason := inspection.BlockedReason
		if reason == "" {
			reason = "This folder cannot be initialized."
		}
		return Repository{}, fmt.Errorf("%w: %s", ErrInvalidRequest, reason)
	}

	identityName := strings.TrimSpace(inspection.Identity.Name)
	identityEmail := strings.TrimSpace(inspection.Identity.Email)
	if req.Identity != nil {
		identityName = strings.TrimSpace(req.Identity.Name)
		identityEmail = strings.TrimSpace(req.Identity.Email)
	}
	if !inspection.Identity.Configured && (identityName == "" || identityEmail == "") {
		return Repository{}, ErrGitIdentityMissing
	}

	if inspection.Kind == InspectGitless {
		if err := s.git.Init(ctx, path); err != nil {
			return Repository{}, fmt.Errorf("%w: %v", ErrGitInitFailed, err)
		}
	}
	checkout, err := s.git.OpenWorktree(ctx, path)
	if err != nil {
		return Repository{}, mapRepoOpenError(err)
	}
	head, err := checkout.Head(ctx)
	if err != nil {
		return Repository{}, mapRepoOpenError(err)
	}
	branch := strings.TrimSpace(head.Branch)
	if branch == "" {
		branch = strings.TrimSpace(req.DefaultBranch)
	}
	if branch == "" {
		branch = "main"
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
		DefaultBranch: branch,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	primary := hostdata.Worktree{
		ID:          newID("wt_"),
		RepoID:      repo.ID,
		Kind:        hostdata.WorktreeKindPrimary,
		Path:        path,
		PathKey:     repo.PathKey,
		Branch:      branch,
		BaseRef:     branch,
		BaseOID:     head.OID,
		State:       hostdata.WorktreeStateCreating,
		StateDetail: "repository preparation in progress",
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	prep := hostdata.RepositoryPreparation{
		State:         hostdata.PreparationPreparing,
		Phase:         "queued",
		Detail:        "Waiting to start",
		IdentityName:  identityName,
		IdentityEmail: identityEmail,
		Attempts:      1,
	}
	if err := s.store.WithTx(ctx, func(tx *hostdata.Tx) error {
		return tx.InsertPreparingRepo(ctx, repo, primary, prep, now)
	}); err != nil {
		if errors.Is(err, hostdata.ErrConflict) {
			return Repository{}, fmt.Errorf("%w: %s", ErrRepoExists, path)
		}
		return Repository{}, err
	}
	repo.Preparation = &prep
	s.publishRepoChanged(repo.ID)
	s.startPreparationWorker(repo.ID)
	return repositoryView(repo), nil
}

// RetryPreparation restarts a failed preparation. It is a no-op for a ready
// repository and a conflict while preparation is already running.
func (s *Service) RetryPreparation(ctx context.Context, repoID string, identity *IdentityInput) (Repository, error) {
	repo, err := s.store.Repositories().Get(ctx, repoID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Repository{}, repoNotFound(repoID)
		}
		return Repository{}, err
	}
	if repo.Ready() {
		return repositoryView(repo), nil
	}
	if repo.Preparation == nil || repo.Preparation.State != hostdata.PreparationFailed {
		return Repository{}, fmt.Errorf("%w: preparation is running", ErrRepoNotReady)
	}
	now := s.now()
	changed, err := s.store.Preparations().RetryCAS(ctx, repoID, now)
	if err != nil {
		return Repository{}, err
	}
	if !changed {
		return Repository{}, fmt.Errorf("%w: preparation changed state", ErrRepoNotReady)
	}
	if identity != nil {
		name := strings.TrimSpace(identity.Name)
		email := strings.TrimSpace(identity.Email)
		if name == "" || email == "" {
			return Repository{}, ErrGitIdentityMissing
		}
		if err := s.store.Preparations().UpdateIdentity(ctx, repoID, name, email, now); err != nil {
			return Repository{}, err
		}
	}
	primary, err := s.primaryWorktree(ctx, repoID)
	if err == nil {
		_ = s.store.Worktrees().UpdateState(ctx, primary.ID,
			hostdata.WorktreeStateCreating, "repository preparation in progress", now)
	}
	s.publishRepoChanged(repoID)
	s.startPreparationWorker(repoID)
	updated, err := s.store.Repositories().Get(ctx, repoID)
	if err != nil {
		return Repository{}, err
	}
	return repositoryView(updated), nil
}

// PreparationStatus returns the repository's current durable preparation.
func (s *Service) PreparationStatus(ctx context.Context, repoID string) (Repository, error) {
	repo, err := s.store.Repositories().Get(ctx, repoID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return Repository{}, repoNotFound(repoID)
		}
		return Repository{}, err
	}
	return repositoryView(repo), nil
}

// ResumePreparations starts a worker for every preparation left incomplete by
// a previous host process.
func (s *Service) ResumePreparations(ctx context.Context) ([]string, error) {
	ids, err := s.store.Preparations().ListPreparing(ctx)
	if err != nil {
		return nil, err
	}
	for _, repoID := range ids {
		s.startPreparationWorker(repoID)
	}
	return ids, nil
}

// SubscribePreparation returns a channel of progress updates and a cancel
// function. The channel is closed when the current preparation finishes.
func (s *Service) SubscribePreparation(repoID string) (<-chan PreparationProgress, func(), error) {
	s.prepMu.Lock()
	defer s.prepMu.Unlock()
	channel := make(chan PreparationProgress, 16)
	if last, ok := s.prepLast[repoID]; ok {
		channel <- last
	}
	id := s.prepSeq
	s.prepSeq++
	subs := s.prepSubs[repoID]
	if subs == nil {
		subs = make(map[uint64]chan PreparationProgress)
		s.prepSubs[repoID] = subs
	}
	subs[id] = channel
	cancel := func() {
		s.prepMu.Lock()
		if current := s.prepSubs[repoID]; current != nil {
			delete(current, id)
			if len(current) == 0 {
				delete(s.prepSubs, repoID)
			}
		}
		s.prepMu.Unlock()
	}
	return channel, cancel, nil
}

func (s *Service) startPreparationWorker(repoID string) {
	s.prepMu.Lock()
	if _, running := s.prepWork[repoID]; running {
		s.prepMu.Unlock()
		return
	}
	if s.prepCtx == nil {
		s.prepMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(s.prepCtx)
	s.prepWork[repoID] = cancel
	delete(s.prepLast, repoID)
	s.prepMu.Unlock()

	go func() {
		defer func() {
			cancel()
			s.prepMu.Lock()
			delete(s.prepWork, repoID)
			s.prepMu.Unlock()
		}()
		s.runPreparation(ctx, repoID)
	}()
}

func (s *Service) runPreparation(ctx context.Context, repoID string) {
	repo, err := s.store.Repositories().Get(ctx, repoID)
	if err != nil {
		return
	}
	if repo.Preparation == nil || repo.Preparation.State != hostdata.PreparationPreparing {
		return
	}
	attempts := repo.Preparation.Attempts
	phase := "queued"
	fail := func(code, message string) {
		if ctx.Err() != nil {
			return
		}
		s.failPreparation(ctx, repoID, phase, attempts, code, message)
	}
	progress := func(nextPhase, detail string) {
		phase = nextPhase
		now := s.now()
		if err := s.store.Preparations().UpdatePhase(ctx, repoID, nextPhase, detail, now); err != nil && ctx.Err() == nil {
			return
		}
		s.publishPreparation(repoID, PreparationProgress{
			State: "preparing", Phase: nextPhase, Detail: detail, Attempts: attempts,
		})
	}

	if _, err := os.Lstat(filepath.Join(repo.Path, ".git")); err != nil {
		progress("initializing", "Initializing Git")
		if err := s.git.Init(ctx, repo.Path); err != nil {
			if ctx.Err() == nil {
				fail("git_init_failed", errorDetail(err))
			}
			return
		}
	}
	checkout, err := s.git.OpenWorktree(ctx, repo.Path)
	if err != nil {
		if ctx.Err() == nil {
			fail("git_init_failed", errorDetail(err))
		}
		return
	}
	head, err := checkout.Head(ctx)
	if err != nil {
		if ctx.Err() == nil {
			fail("git_init_failed", errorDetail(err))
		}
		return
	}
	if !head.Unborn && head.OID != "" {
		if err := s.finalizePreparation(ctx, repoID, checkout, attempts, 0, false); err != nil {
			fail(preparationErrorCode(err, "finalizing"), errorDetail(err))
		}
		return
	}

	progress("identity", "Configuring the author identity")
	name, hasName, err := s.git.ConfigGet(ctx, repo.Path, "user.name")
	if err != nil {
		if ctx.Err() == nil {
			fail("git_identity_missing", errorDetail(err))
		}
		return
	}
	email, hasEmail, err := s.git.ConfigGet(ctx, repo.Path, "user.email")
	if err != nil {
		if ctx.Err() == nil {
			fail("git_identity_missing", errorDetail(err))
		}
		return
	}
	if !hasName || strings.TrimSpace(name) == "" {
		if repo.Preparation.IdentityName == "" {
			fail("git_identity_missing", "Git author name is not configured.")
			return
		}
		if err := s.git.ConfigSetLocal(ctx, repo.Path, "user.name", repo.Preparation.IdentityName); err != nil {
			if ctx.Err() == nil {
				fail("git_identity_missing", errorDetail(err))
			}
			return
		}
	}
	if !hasEmail || strings.TrimSpace(email) == "" {
		if repo.Preparation.IdentityEmail == "" {
			fail("git_identity_missing", "Git author email is not configured.")
			return
		}
		if err := s.git.ConfigSetLocal(ctx, repo.Path, "user.email", repo.Preparation.IdentityEmail); err != nil {
			if ctx.Err() == nil {
				fail("git_identity_missing", errorDetail(err))
			}
			return
		}
	}

	progress("ignoring", "Preparing ignore rules")
	ignorePath := filepath.Join(repo.Path, ".gitignore")
	_, ignoreErr := os.Lstat(ignorePath)
	hadIgnore := ignoreErr == nil
	createdIgnore := false
	if !hadIgnore && hasVisibleEntries(repo.Path) {
		content := strings.Join(GeneratedIgnorePatterns, "\n") + "\n"
		file, err := os.OpenFile(ignorePath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			if !errors.Is(err, os.ErrExist) {
				if ctx.Err() == nil {
					fail("git_commit_failed", errorDetail(err))
				}
				return
			}
		} else {
			if _, writeErr := file.WriteString(content); writeErr != nil {
				_ = file.Close()
				if ctx.Err() == nil {
					fail("git_commit_failed", errorDetail(writeErr))
				}
				return
			}
			_ = file.Close()
			createdIgnore = true
		}
	}

	progress("staging", "Staging files")
	var excludes []string
	if hadIgnore {
		excludes = GeneratedIgnorePatterns
	}
	count, err := checkout.StageAll(ctx, excludes)
	if err != nil {
		if ctx.Err() == nil {
			fail(preparationErrorCode(err, "staging"), errorDetail(err))
		}
		return
	}

	progress("committing", "Creating the first commit")
	if _, err := checkout.Commit(ctx, "Initial commit", gitx.CommitOptions{
		AllowEmpty: true, NoVerify: true,
	}); err != nil {
		if ctx.Err() == nil {
			fail(preparationErrorCode(err, "committing"), errorDetail(err))
		}
		return
	}
	if err := s.finalizePreparation(ctx, repoID, checkout, attempts, count, createdIgnore); err != nil {
		if ctx.Err() == nil {
			fail(preparationErrorCode(err, "finalizing"), errorDetail(err))
		}
	}
}

func (s *Service) finalizePreparation(
	ctx context.Context,
	repoID string,
	checkout *gitx.Worktree,
	attempts, committedFiles int,
	createdIgnore bool,
) error {
	head, err := checkout.Head(ctx)
	if err != nil {
		return err
	}
	if head.Unborn || head.OID == "" {
		return &preparationError{code: "git_commit_failed", message: "the first commit did not create HEAD"}
	}
	if head.Detached || head.Branch == "" {
		return &preparationError{code: "git_commit_failed", message: "HEAD is detached after the first commit"}
	}
	now := s.now()
	repo, err := s.store.Repositories().Get(ctx, repoID)
	if err != nil {
		return err
	}
	if repo.DefaultBranch != head.Branch {
		if err := s.store.Repositories().UpdateDefaultBranch(ctx, repoID, head.Branch, now); err != nil {
			return err
		}
	}
	primary, err := s.primaryWorktree(ctx, repoID)
	if err != nil {
		return err
	}
	if err := s.store.Worktrees().UpdateReady(ctx, primary.ID, head.Branch, head.Branch, head.OID, now); err != nil {
		return err
	}
	detail := fmt.Sprintf("Committed %d file(s)", committedFiles)
	if createdIgnore {
		detail += " and created .gitignore"
	}
	if err := s.store.Preparations().Finish(ctx, repoID, hostdata.PreparationReady,
		"done", detail, "", "", now); err != nil {
		return err
	}
	s.publishPreparation(repoID, PreparationProgress{
		State: "ready", Phase: "done", Detail: detail, Attempts: attempts,
	})
	s.closePreparationSubs(repoID)
	s.publishRepoChanged(repoID)
	s.publishWorktreeChanged(primary.ID)
	return nil
}

func (s *Service) failPreparation(
	ctx context.Context,
	repoID, phase string,
	attempts int,
	code, message string,
) {
	message = truncateDetail(message, 2000)
	now := s.now()
	_ = s.store.Preparations().Finish(ctx, repoID, hostdata.PreparationFailed,
		phase, message, code, message, now)
	if primary, err := s.primaryWorktree(ctx, repoID); err == nil {
		_ = s.store.Worktrees().UpdateState(ctx, primary.ID,
			hostdata.WorktreeStateInconsistent, message, now)
		s.publishWorktreeChanged(primary.ID)
	}
	s.publishPreparation(repoID, PreparationProgress{
		State: "failed", Phase: phase, Detail: message,
		ErrorCode: code, ErrorMessage: message, Attempts: attempts,
	})
	s.closePreparationSubs(repoID)
	s.publishRepoChanged(repoID)
}

func (s *Service) publishPreparation(repoID string, progress PreparationProgress) {
	s.prepMu.Lock()
	s.prepLast[repoID] = progress
	subs := s.prepSubs[repoID]
	for _, channel := range subs {
		select {
		case channel <- progress:
		default:
		}
	}
	s.prepMu.Unlock()
}

func (s *Service) closePreparationSubs(repoID string) {
	s.prepMu.Lock()
	subs := s.prepSubs[repoID]
	delete(s.prepSubs, repoID)
	s.prepMu.Unlock()
	for _, channel := range subs {
		close(channel)
	}
}

func (s *Service) primaryWorktree(ctx context.Context, repoID string) (hostdata.Worktree, error) {
	worktrees, err := s.store.Worktrees().ListByRepo(ctx, repoID)
	if err != nil {
		return hostdata.Worktree{}, err
	}
	for _, worktree := range worktrees {
		if worktree.Kind == hostdata.WorktreeKindPrimary {
			return worktree, nil
		}
	}
	return hostdata.Worktree{}, fmt.Errorf("%w: primary worktree for %s", ErrWorktreeNotFound, repoID)
}

func hasVisibleEntries(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if entry.Name() != ".git" {
			return true
		}
	}
	return false
}

func preparationErrorCode(err error, phase string) string {
	var prepErr *preparationError
	if errors.As(err, &prepErr) {
		return prepErr.code
	}
	switch {
	case errors.Is(err, gitx.ErrIdentityMissing):
		return "git_identity_missing"
	case errors.Is(err, gitx.ErrGitUnavailable), errors.Is(err, gitx.ErrUnsupportedGit):
		return "git_unavailable"
	}
	switch phase {
	case "initializing":
		return "git_init_failed"
	case "committing", "finalizing":
		return "git_commit_failed"
	default:
		return "git_commit_failed"
	}
}

func errorDetail(err error) string {
	var prepErr *preparationError
	if errors.As(err, &prepErr) {
		return prepErr.message
	}
	return truncateDetail(err.Error(), 2000)
}

func truncateDetail(text string, limit int) string {
	text = strings.TrimSpace(text)
	if len(text) <= limit {
		return text
	}
	return text[:limit]
}
