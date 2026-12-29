package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// Reconcile validates stored worktrees against Git and the filesystem. It
// repairs interrupted creating/removing transitions and returns human-readable
// warnings; it never adopts or prunes unmanaged worktrees.
func (s *Service) Reconcile(ctx context.Context) ([]string, error) {
	repos, err := s.store.Repositories().List(ctx)
	if err != nil {
		return nil, err
	}
	var warnings []string
	for _, repo := range repos {
		// Preparation owns the repository's state until it is ready; the
		// preparation manager resumes or retries it separately.
		if repo.Preparation != nil && repo.Preparation.State != hostdata.PreparationReady {
			continue
		}
		records, err := s.store.Worktrees().ListByRepo(ctx, repo.ID)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: list worktrees: %v", repo.ID, err))
			continue
		}
		if _, err := os.Stat(repo.Path); errors.Is(err, os.ErrNotExist) {
			warnings = append(warnings, fmt.Sprintf("repository %s: path is missing", repo.ID))
			for _, record := range records {
				s.reconcileState(ctx, record, hostdata.WorktreeStateMissing,
					"repository path is missing", record.Branch, &warnings)
			}
			continue
		} else if err != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: stat: %v", repo.ID, err))
			for _, record := range records {
				s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
					"repository path is unavailable", record.Branch, &warnings)
			}
			continue
		}
		engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: open: %v", repo.ID, err))
			for _, record := range records {
				s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
					"repository cannot be opened", record.Branch, &warnings)
			}
			continue
		}
		// Drop Git worktree registrations whose checkouts are gone (for
		// example worktrees created under a deleted temporary profile) so they
		// do not linger as prunable entries in the repository.
		if pruneErr := engineRepo.PruneWorktrees(ctx); pruneErr != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: prune git worktrees: %v", repo.ID, pruneErr))
		}
		infos, err := engineRepo.Worktrees(ctx)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: list git worktrees: %v", repo.ID, err))
			for _, record := range records {
				s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
					"git worktrees cannot be listed", record.Branch, &warnings)
			}
			continue
		}
		observed := make(map[string]gitx.WorktreeInfo, len(infos))
		for _, info := range infos {
			observed[hostdata.PathKey(info.Path)] = info
		}

		primary := primaryRecord(records)
		if primary == nil && len(infos) > 0 {
			repaired, ok := s.repairPrimary(ctx, repo, infos[0])
			if ok {
				records = append(records, repaired)
				warnings = append(warnings,
					fmt.Sprintf("repository %s: restored missing primary worktree row", repo.ID))
				primary = &repaired
			}
		}

		known := make(map[string]bool, len(records))
		for _, record := range records {
			known[hostdata.PathKey(record.Path)] = true
			s.reconcileWorktree(ctx, record, observed, &warnings)
		}
		for _, info := range infos {
			if known[hostdata.PathKey(info.Path)] {
				continue
			}
			warnings = append(warnings,
				fmt.Sprintf("repository %s: unmanaged worktree at %s", repo.ID, info.Path))
		}
		if primary == nil && len(infos) == 0 {
			warnings = append(warnings, fmt.Sprintf("repository %s: no worktrees found", repo.ID))
		}
	}
	return warnings, nil
}

// PruneStaleWorktrees removes Git worktree registrations whose checkout
// directories no longer exist. Live checkouts, branches, and worktree rows are
// left untouched; host teardown calls it so deleted profile data does not
// linger as prunable metadata in registered repositories.
func (s *Service) PruneStaleWorktrees(ctx context.Context) []string {
	repos, err := s.store.Repositories().List(ctx)
	if err != nil {
		return []string{fmt.Sprintf("list repositories: %v", err)}
	}
	var warnings []string
	for _, repo := range repos {
		if ctx.Err() != nil {
			warnings = append(warnings, ctx.Err().Error())
			break
		}
		if _, statErr := os.Stat(repo.Path); statErr != nil {
			continue
		}
		engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: open for prune: %v", repo.ID, err))
			continue
		}
		if err := engineRepo.PruneWorktrees(ctx); err != nil {
			warnings = append(warnings, fmt.Sprintf("repository %s: prune worktrees: %v", repo.ID, err))
		}
	}
	return warnings
}

func primaryRecord(records []hostdata.Worktree) *hostdata.Worktree {
	for i := range records {
		if records[i].Kind == hostdata.WorktreeKindPrimary {
			return &records[i]
		}
	}
	return nil
}

func (s *Service) reconcileWorktree(ctx context.Context, record hostdata.Worktree, observed map[string]gitx.WorktreeInfo, warnings *[]string) {
	_, registered := observed[hostdata.PathKey(record.Path)]
	_, pathErr := os.Stat(record.Path)
	pathExists := pathErr == nil
	switch record.State {
	case hostdata.WorktreeStateCreating:
		s.reconcileCreating(ctx, record, registered, pathExists, warnings)
	case hostdata.WorktreeStateRemoving:
		s.reconcileRemoving(ctx, record, registered, pathExists, warnings)
	default:
		if !pathExists {
			s.reconcileState(ctx, record, hostdata.WorktreeStateMissing,
				"worktree path is missing", record.Branch, warnings)
			return
		}
		if !registered {
			if record.Kind == hostdata.WorktreeKindPrimary {
				s.reconcileState(ctx, record, hostdata.WorktreeStateMissing,
					"primary checkout is not registered", record.Branch, warnings)
			} else {
				s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
					"checkout path is not registered", record.Branch, warnings)
			}
			return
		}
		head, err := s.openHead(ctx, record.Path)
		if err != nil {
			s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
				"checkout cannot be opened", record.Branch, warnings)
			return
		}
		if record.Kind == hostdata.WorktreeKindPrimary {
			if head.Detached || head.Unborn || head.Branch == "" {
				s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
					"primary checkout HEAD is not on a branch", "", warnings)
				return
			}
			s.reconcileState(ctx, record, hostdata.WorktreeStateReady, "", head.Branch, warnings)
			return
		}
		if head.Detached || head.Unborn || head.Branch != record.Branch {
			s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
				"checkout branch does not match the stored branch", record.Branch, warnings)
			return
		}
		s.reconcileState(ctx, record, hostdata.WorktreeStateReady, "", record.Branch, warnings)
	}
}

func (s *Service) reconcileCreating(ctx context.Context, record hostdata.Worktree, registered, pathExists bool, warnings *[]string) {
	if !pathExists {
		count, err := s.store.Worktrees().CountSessions(ctx, record.ID)
		if err != nil {
			*warnings = append(*warnings, fmt.Sprintf("worktree %s: count sessions: %v", record.ID, err))
			return
		}
		if count > 0 {
			s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
				"incomplete worktree still has sessions", record.Branch, warnings)
			return
		}
		repo, repoErr := s.repositoryForRecord(ctx, record)
		if repoErr == nil {
			_ = repo.PruneWorktrees(ctx)
		}
		if err := s.store.Worktrees().Delete(ctx, record.ID); err != nil {
			*warnings = append(*warnings, fmt.Sprintf("worktree %s: drop incomplete row: %v", record.ID, err))
		}
		return
	}
	if !registered {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"creation was interrupted; checkout is not registered", record.Branch, warnings)
		return
	}
	head, err := s.openHead(ctx, record.Path)
	if err != nil {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"creation was interrupted; checkout cannot be opened", record.Branch, warnings)
		return
	}
	if head.Detached || head.Unborn || head.Branch != record.Branch {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"creation was interrupted; checkout branch does not match", record.Branch, warnings)
		return
	}
	s.reconcileState(ctx, record, hostdata.WorktreeStateReady, "", record.Branch, warnings)
}

func (s *Service) reconcileRemoving(ctx context.Context, record hostdata.Worktree, registered, pathExists bool, warnings *[]string) {
	count, err := s.store.Worktrees().CountSessions(ctx, record.ID)
	if err != nil {
		*warnings = append(*warnings, fmt.Sprintf("worktree %s: count sessions: %v", record.ID, err))
		return
	}
	if count > 0 {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"worktree is removing but still has sessions", record.Branch, warnings)
		return
	}
	if !pathExists {
		if registered {
			if repo, repoErr := s.repositoryForRecord(ctx, record); repoErr == nil {
				_ = repo.PruneWorktrees(ctx)
			}
		}
		if err := s.store.Worktrees().Delete(ctx, record.ID); err != nil {
			*warnings = append(*warnings, fmt.Sprintf("worktree %s: finish removal: %v", record.ID, err))
		}
		return
	}
	if !registered {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"removal was interrupted; checkout is not registered", record.Branch, warnings)
		return
	}
	head, err := s.openHead(ctx, record.Path)
	if err != nil {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"removal was interrupted; checkout cannot be opened", record.Branch, warnings)
		return
	}
	if head.Detached || head.Unborn || head.Branch != record.Branch {
		s.reconcileState(ctx, record, hostdata.WorktreeStateInconsistent,
			"removal was interrupted; checkout branch does not match", record.Branch, warnings)
		return
	}
	s.reconcileState(ctx, record, hostdata.WorktreeStateReady, "", record.Branch, warnings)
}

func (s *Service) reconcileState(ctx context.Context, record hostdata.Worktree, state hostdata.WorktreeState, detail, branch string, warnings *[]string) {
	if record.State != state || record.StateDetail != detail {
		if err := s.store.Worktrees().UpdateState(ctx, record.ID, state, detail, s.now()); err != nil {
			*warnings = append(*warnings, fmt.Sprintf("worktree %s: set state %s: %v", record.ID, state, err))
			return
		}
		if state == hostdata.WorktreeStateMissing || state == hostdata.WorktreeStateInconsistent {
			*warnings = append(*warnings, fmt.Sprintf("worktree %s: %s: %s", record.ID, state, detail))
		}
	}
	if record.Branch != branch {
		if err := s.store.Worktrees().UpdateBranch(ctx, record.ID, branch, s.now()); err != nil {
			*warnings = append(*warnings, fmt.Sprintf("worktree %s: set branch %q: %v", record.ID, branch, err))
		}
	}
}

func (s *Service) openHead(ctx context.Context, path string) (gitx.HeadInfo, error) {
	checkout, err := s.git.OpenWorktree(ctx, path)
	if err != nil {
		return gitx.HeadInfo{}, err
	}
	return checkout.Head(ctx)
}

func (s *Service) repositoryForRecord(ctx context.Context, record hostdata.Worktree) (*gitx.Repository, error) {
	repo, err := s.store.Repositories().Get(ctx, record.RepoID)
	if err != nil {
		return nil, err
	}
	return s.git.OpenRepository(ctx, repo.Path)
}

func (s *Service) repairPrimary(ctx context.Context, repo hostdata.Repository, info gitx.WorktreeInfo) (hostdata.Worktree, bool) {
	now := s.now()
	state := hostdata.WorktreeStateReady
	detail := ""
	branch := info.Branch
	baseOID := info.Head
	if baseOID == "" {
		baseOID = "unknown"
		state = hostdata.WorktreeStateInconsistent
		detail = "primary checkout has no commit or branch"
	}
	if info.Detached || branch == "" {
		branch = ""
		state = hostdata.WorktreeStateInconsistent
		detail = "primary checkout HEAD is not on a branch"
	}
	record := hostdata.Worktree{
		ID: newID("wt_"), RepoID: repo.ID, Kind: hostdata.WorktreeKindPrimary,
		Path: info.Path, PathKey: hostdata.PathKey(info.Path), Branch: branch,
		BaseRef: repo.DefaultBranch, BaseOID: baseOID, State: state,
		StateDetail: detail, CreatedAt: now, UpdatedAt: now,
	}
	if err := s.store.Worktrees().Insert(ctx, record); err != nil {
		return hostdata.Worktree{}, false
	}
	return record, true
}
