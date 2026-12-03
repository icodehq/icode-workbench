package session

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

const (
	stageWorktree = "worktree-create"
	stageProvider = "provider-materialize"
	stageActivity = "activity-prepare"
	stageSpawn    = "spawn"
)

func (s *Service) Create(ctx context.Context, req CreateRequest) (LaunchResult, error) {
	if ctx == nil {
		return LaunchResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	st, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	if !filepath.IsAbs(req.RepositoryPath) {
		return LaunchResult{}, fmt.Errorf("%w: RepositoryPath must be absolute", ErrInvalidRequest)
	}
	if !validRepoID(req.RepositoryID) {
		return LaunchResult{}, fmt.Errorf("%w: invalid RepositoryID", ErrInvalidRequest)
	}
	if req.Harness == "" || req.ProviderID == "" {
		return LaunchResult{}, fmt.Errorf("%w: Harness and ProviderID are required", ErrInvalidRequest)
	}
	repo, err := s.git.OpenRepository(ctx, req.RepositoryPath)
	if err != nil {
		return LaunchResult{}, err
	}
	if repo.Bare() {
		return LaunchResult{}, fmt.Errorf("%w: bare repositories are not supported", ErrInvalidRequest)
	}
	baseRef := req.StartFrom
	if baseRef == "" {
		baseRef = "HEAD"
	}
	baseOID, err := repo.ResolveCommit(ctx, baseRef)
	if err != nil {
		return LaunchResult{}, err
	}
	def, detection, err := s.detect(ctx, req.Harness)
	if err != nil {
		return LaunchResult{}, err
	}
	providerCfg, providerPlan, err := s.resolveProvider(ctx, req.Harness, req.ProviderID)
	if err != nil {
		return LaunchResult{}, err
	}
	sessionID := s.opts.NewID("ses_")
	worktreeID := s.opts.NewID("wt_")
	incarnationID := s.opts.NewID("inc_")
	for prefix, value := range map[string]string{"ses_": sessionID, "wt_": worktreeID, "inc_": incarnationID} {
		if err := validateGeneratedID(prefix, value); err != nil {
			return LaunchResult{}, err
		}
	}
	var resumeToken string
	var createArgs []string
	if def.AssignsResumeToken {
		resumeToken = s.opts.NewID("cnv_")
		if err := validateGeneratedID("cnv_", resumeToken); err != nil {
			return LaunchResult{}, err
		}
		createArgs, err = def.CreatePlan(resumeToken)
		if err != nil {
			return LaunchResult{}, err
		}
	}
	branch := branchForSession(sessionID)
	if err := branchAvailable(ctx, repo, branch); err != nil {
		return LaunchResult{}, err
	}
	worktreePath := managedWorktreePath(s.opts.WorktreeRoot, req.RepositoryID, worktreeID)
	if err := managedPath(s.opts.WorktreeRoot, worktreePath); err != nil {
		return LaunchResult{}, err
	}
	now := s.nowMillis()
	rec := record{
		ID: sessionID, RepoID: req.RepositoryID, RepoPath: repo.Root(),
		ProviderID: req.ProviderID, Harness: req.Harness,
		WorktreeID: worktreeID, WorktreePath: worktreePath, Branch: branch,
		BaseOID: baseOID, State: StateStarting, IncarnationID: incarnationID,
		ResumeToken: resumeToken, CreatedAt: now, UpdatedAt: now,
	}
	if err := st.insert(ctx, rec); err != nil {
		return LaunchResult{}, err
	}
	if _, err := createWorktree(ctx, repo, s.opts.WorktreeRoot, req.RepositoryID, worktreeID, branch, baseOID); err != nil {
		return s.failLaunch(ctx, rec, stageWorktree, err)
	}
	cols, rows := defaultDimensions(req.Cols, req.Rows)
	return s.launch(ctx, rec, def, detection, providerCfg, providerPlan, createArgs, cols, rows)
}

func (s *Service) launch(ctx context.Context, rec record, def harness.Definition, detection harness.Detection, providerCfg provider.Config, providerPlan *provider.Plan, extraArgs []string, cols, rows uint16) (LaunchResult, error) {
	if s.providerFiles == nil {
		return s.failLaunch(ctx, rec, stageProvider, fmt.Errorf("%w: no provider files", ErrProviderUnavailable))
	}
	materialization, err := s.providerFiles.Materialize(ctx, providerCfg, providerPlan, rec.IncarnationID)
	if err != nil {
		return s.failLaunch(ctx, rec, stageProvider, err)
	}
	providerSpec := materialization.Spec
	closeProvider := func() {
		if materialization.Close != nil {
			_ = materialization.Close()
		}
	}
	env, err := s.prepareEnv(def, rec, providerSpec)
	if err != nil {
		closeProvider()
		return s.failLaunch(ctx, rec, stageProvider, err)
	}
	prepared, err := s.activity.Prepare(activity.Spec{
		SessionID: rec.ID, IncarnationID: rec.IncarnationID, Harness: rec.Harness,
		Version: detection.Version, Capabilities: activityCapabilities(def), Env: env,
	})
	if err != nil {
		closeProvider()
		return s.failLaunch(ctx, rec, stageActivity, err)
	}
	argv := composeArgs(detection, providerSpec, extraArgs, prepared.Args)
	ptySession, err := s.pty.Create(ptyx.Spec{
		ID: rec.IncarnationID, Argv: argv, Dir: rec.WorktreePath,
		Env: prepared.Env, Cols: cols, Rows: rows, Observer: prepared.Observer,
	})
	if err != nil {
		if prepared.Close != nil {
			_ = prepared.Close()
		}
		closeProvider()
		return s.failLaunch(ctx, rec, stageSpawn, err)
	}
	rt := &sessionRuntime{
		pty: ptySession, prepared: &prepared, incarnationID: rec.IncarnationID, harness: rec.Harness,
		providerClean: materialization.Close,
	}
	s.setRuntime(rec.ID, rt)
	go s.watchExit(rec.ID, rec.IncarnationID, ptySession)
	ok, err := s.storeMarkLive(ctx, rec.ID, rec.IncarnationID)
	if err != nil || !ok {
		_ = s.pty.Remove(rec.IncarnationID)
		s.setRuntime(rec.ID, nil)
		if prepared.Close != nil {
			_ = prepared.Close()
		}
		closeProvider()
		if err == nil {
			err = errors.New("session: lost live transition")
		}
		return s.failLaunch(ctx, rec, stageSpawn, err)
	}
	updated, err := mustGet(ctx, s, rec.ID)
	if err != nil {
		return LaunchResult{}, err
	}
	s.publishState(updated)
	return LaunchResult{Session: s.snapshot(updated), Warnings: append([]string(nil), prepared.Warnings...)}, nil
}

func (s *Service) storeMarkLive(ctx context.Context, id, incarnationID string) (bool, error) {
	st, err := s.mustStore()
	if err != nil {
		return false, err
	}
	return st.markLive(ctx, id, incarnationID, s.nowMillis())
}

func (s *Service) failLaunch(ctx context.Context, rec record, stage string, cause error) (LaunchResult, error) {
	serr := sanitizeError(cause)
	st, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	_, _ = st.markTerminal(ctx, rec.ID, rec.IncarnationID, StateFailed, nil, false, serr, s.nowMillis())
	updated, getErr := st.get(ctx, rec.ID)
	if getErr == nil {
		s.publishState(updated)
	}
	return LaunchResult{}, &LaunchError{SessionID: rec.ID, Stage: stage, Err: cause}
}

func mustGet(ctx context.Context, s *Service, id string) (record, error) {
	st, err := s.mustStore()
	if err != nil {
		return record{}, err
	}
	return st.get(ctx, id)
}
