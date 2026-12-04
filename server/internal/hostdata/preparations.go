package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// PreparationStore reads and writes repository preparation jobs.
type PreparationStore struct {
	q dbtx
}

// Insert starts a preparation row for a repository.
func (s PreparationStore) Insert(ctx context.Context, repoID string, prep RepositoryPreparation, now time.Time) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO repo_preparations (
  repo_id, state, phase, detail, error_code, error_message,
  identity_name, identity_email, attempts, started_at, completed_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
		repoID, string(prep.State), prep.Phase, prep.Detail,
		prep.ErrorCode, prep.ErrorMessage, prep.IdentityName, prep.IdentityEmail,
		prep.Attempts, epochMillis(now), epochMillis(now))
	return mapSQLError(err)
}

// Get returns a repository's preparation row.
func (s PreparationStore) Get(ctx context.Context, repoID string) (RepositoryPreparation, error) {
	var (
		prep  RepositoryPreparation
		state string
	)
	err := s.q.QueryRowContext(ctx, `
SELECT state, phase, detail, error_code, error_message,
       identity_name, identity_email, attempts
FROM repo_preparations WHERE repo_id = ?`, repoID).Scan(
		&state, &prep.Phase, &prep.Detail, &prep.ErrorCode, &prep.ErrorMessage,
		&prep.IdentityName, &prep.IdentityEmail, &prep.Attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return RepositoryPreparation{}, notFound("repository preparation", repoID)
	}
	if err != nil {
		return RepositoryPreparation{}, mapSQLError(err)
	}
	prep.State = PreparationState(state)
	return prep, nil
}

// UpdatePhase records progress within a running preparation.
func (s PreparationStore) UpdatePhase(ctx context.Context, repoID, phase, detail string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE repo_preparations SET phase = ?, detail = ?, updated_at = ?
WHERE repo_id = ? AND state = 'preparing'`,
		phase, detail, epochMillis(now), repoID))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("repository preparation", repoID)
	}
	return nil
}

// UpdateIdentity stores the author identity used when the repository has none.
func (s PreparationStore) UpdateIdentity(ctx context.Context, repoID, name, email string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE repo_preparations SET identity_name = ?, identity_email = ?, updated_at = ?
WHERE repo_id = ?`,
		name, email, epochMillis(now), repoID))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("repository preparation", repoID)
	}
	return nil
}

// Finish moves a preparation to ready or failed.
func (s PreparationStore) Finish(
	ctx context.Context,
	repoID string,
	state PreparationState,
	phase, detail, errorCode, errorMessage string,
	now time.Time,
) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE repo_preparations
SET state = ?, phase = ?, detail = ?, error_code = ?, error_message = ?,
    completed_at = ?, updated_at = ?
WHERE repo_id = ?`,
		string(state), phase, detail, errorCode, errorMessage,
		epochMillis(now), epochMillis(now), repoID))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("repository preparation", repoID)
	}
	return nil
}

// RetryCAS moves a failed preparation back to preparing and bumps attempts.
func (s PreparationStore) RetryCAS(ctx context.Context, repoID string, now time.Time) (bool, error) {
	return rowsAffected(s.q.ExecContext(ctx, `
UPDATE repo_preparations
SET state = 'preparing', phase = 'queued', detail = '',
    error_code = '', error_message = '', attempts = attempts + 1,
    started_at = ?, completed_at = NULL, updated_at = ?
WHERE repo_id = ? AND state = 'failed'`,
		epochMillis(now), epochMillis(now), repoID))
}

// ListPreparing returns repository IDs whose preparation must resume.
func (s PreparationStore) ListPreparing(ctx context.Context) ([]string, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT repo_id FROM repo_preparations WHERE state = 'preparing' ORDER BY updated_at, repo_id`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var repoID string
		if err := rows.Scan(&repoID); err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, repoID)
	}
	return out, mapSQLError(rows.Err())
}
