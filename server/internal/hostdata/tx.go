package hostdata

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// Tx is a host database transaction. Typed stores created from it write
// through the transaction.
type Tx struct {
	tx *sql.Tx
}

// Repositories returns the repository store backed by the transaction.
func (t *Tx) Repositories() RepoStore { return RepoStore{q: t.tx} }

// Worktrees returns the worktree store backed by the transaction.
func (t *Tx) Worktrees() WorktreeStore { return WorktreeStore{q: t.tx} }

// Sessions returns the session store backed by the transaction.
func (t *Tx) Sessions() SessionStore { return SessionStore{q: t.tx} }

// Chat returns the chat store backed by the transaction.
func (t *Tx) Chat() ChatStore { return ChatStore{q: t.tx} }

// Bots returns the Bot store backed by the transaction.
func (t *Tx) Bots() BotStore { return BotStore{q: t.tx} }

// Preparations returns the repository preparation store backed by the transaction.
func (t *Tx) Preparations() PreparationStore { return PreparationStore{q: t.tx} }

// Groups returns the group workspace store backed by the transaction.
func (t *Tx) Groups() GroupWorkspaceStore { return GroupWorkspaceStore{q: t.tx} }

// InsertRepoWithPrimary inserts a repository and its primary worktree in one
// transaction. The caller usually wraps this in Store.WithTx.
func (t *Tx) InsertRepoWithPrimary(ctx context.Context, repo Repository, primary Worktree) error {
	if primary.RepoID != repo.ID {
		return fmt.Errorf("hostdata: primary worktree repo %q does not match repository %q", primary.RepoID, repo.ID)
	}
	if primary.Kind != WorktreeKindPrimary {
		return fmt.Errorf("%w: primary worktree must have kind %q", ErrInvalidState, WorktreeKindPrimary)
	}
	if err := t.Repositories().Insert(ctx, repo); err != nil {
		return err
	}
	return t.Worktrees().Insert(ctx, primary)
}

// InsertPreparingRepo inserts a repository, its primary worktree, and its
// preparation row in one transaction. The caller starts the worker afterwards.
func (t *Tx) InsertPreparingRepo(
	ctx context.Context,
	repo Repository,
	primary Worktree,
	prep RepositoryPreparation,
	now time.Time,
) error {
	if err := t.InsertRepoWithPrimary(ctx, repo, primary); err != nil {
		return err
	}
	return t.Preparations().Insert(ctx, repo.ID, prep, now)
}

// CreateSessionIfWorktreeReady inserts a starting session only when its
// worktree is ready. It is the transactional half of session creation; the
// caller performs provider preparation and PTY launch after this commits.
func (t *Tx) CreateSessionIfWorktreeReady(ctx context.Context, session Session) (Session, error) {
	if session.State != SessionStateStarting {
		return Session{}, fmt.Errorf("%w: new session must be starting", ErrInvalidState)
	}
	worktree, err := t.Worktrees().Get(ctx, session.WorktreeID)
	if err != nil {
		return Session{}, err
	}
	if worktree.State != WorktreeStateReady {
		return Session{}, fmt.Errorf("%w: worktree %s is %s", ErrWorktreeNotReady, worktree.ID, worktree.State)
	}
	if err := t.Sessions().Insert(ctx, session); err != nil {
		return Session{}, err
	}
	return session, nil
}

// CreateBotSession inserts a starting chat session attached to a Bot. The Bot
// must exist; the caller resolves and validates the workspace first.
func (t *Tx) CreateBotSession(ctx context.Context, session Session) (Session, error) {
	if session.State != SessionStateStarting {
		return Session{}, fmt.Errorf("%w: new session must be starting", ErrInvalidState)
	}
	if session.BotID == "" || session.WorktreeID != "" || session.Kind != SessionKindChat {
		return Session{}, fmt.Errorf("%w: bot session must be a chat attached to a bot", ErrInvalidState)
	}
	if _, err := t.Bots().Get(ctx, session.BotID); err != nil {
		return Session{}, err
	}
	if err := t.Sessions().Insert(ctx, session); err != nil {
		return Session{}, err
	}
	return session, nil
}

// BeginWorktreeRemoval checks that a managed worktree can be removed and
// transitions it to removing. It returns the pre-transition worktree so the
// caller can restore it if the Git removal fails.
func (t *Tx) BeginWorktreeRemoval(ctx context.Context, worktreeID string, now time.Time) (Worktree, error) {
	worktree, err := t.Worktrees().Get(ctx, worktreeID)
	if err != nil {
		return Worktree{}, err
	}
	if worktree.Kind == WorktreeKindPrimary {
		return Worktree{}, fmt.Errorf("%w: %s", ErrPrimaryWorktree, worktree.ID)
	}
	if !worktree.State.removable() {
		return Worktree{}, fmt.Errorf("%w: worktree %s is %s", ErrWorktreeNotReady, worktree.ID, worktree.State)
	}
	count, err := t.Worktrees().CountSessions(ctx, worktree.ID)
	if err != nil {
		return Worktree{}, err
	}
	if count > 0 {
		return Worktree{}, fmt.Errorf("%w: worktree %s has %d session(s)", ErrWorktreeHasSessions, worktree.ID, count)
	}
	ok, err := t.Worktrees().UpdateStateCAS(ctx, worktree.ID,
		[]WorktreeState{WorktreeStateReady, WorktreeStateMissing, WorktreeStateInconsistent},
		WorktreeStateRemoving, "", now)
	if err != nil {
		return Worktree{}, err
	}
	if !ok {
		return Worktree{}, fmt.Errorf("%w: worktree %s changed state", ErrWorktreeNotReady, worktree.ID)
	}
	return worktree, nil
}
