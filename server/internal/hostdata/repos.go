package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// RepoStore reads and writes repositories.
type RepoStore struct {
	q dbtx
}

// Insert inserts a repository.
func (s RepoStore) Insert(ctx context.Context, repo Repository) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO repositories (id, path, path_key, name, default_branch, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?)`,
		repo.ID, repo.Path, repo.PathKey, repo.Name, repo.DefaultBranch,
		epochMillis(repo.CreatedAt), epochMillis(repo.UpdatedAt))
	return mapSQLError(err)
}

// Get returns a repository by ID.
func (s RepoStore) Get(ctx context.Context, id string) (Repository, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT r.id, r.path, r.path_key, r.name, r.default_branch, r.created_at, r.updated_at,
       p.state, p.phase, p.detail, p.error_code, p.error_message,
       p.identity_name, p.identity_email, p.attempts
FROM repositories r
LEFT JOIN repo_preparations p ON p.repo_id = r.id
WHERE r.id = ?`, id)
	repo, err := scanRepository(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Repository{}, notFound("repository", id)
	}
	return repo, mapSQLError(err)
}

// GetByPathKey returns a repository by its normalized path key.
func (s RepoStore) GetByPathKey(ctx context.Context, pathKey string) (Repository, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT r.id, r.path, r.path_key, r.name, r.default_branch, r.created_at, r.updated_at,
       p.state, p.phase, p.detail, p.error_code, p.error_message,
       p.identity_name, p.identity_email, p.attempts
FROM repositories r
LEFT JOIN repo_preparations p ON p.repo_id = r.id
WHERE r.path_key = ?`, pathKey)
	repo, err := scanRepository(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Repository{}, notFound("repository", pathKey)
	}
	return repo, mapSQLError(err)
}

// List returns every repository ordered by creation time.
func (s RepoStore) List(ctx context.Context) ([]Repository, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT r.id, r.path, r.path_key, r.name, r.default_branch, r.created_at, r.updated_at,
       p.state, p.phase, p.detail, p.error_code, p.error_message,
       p.identity_name, p.identity_email, p.attempts
FROM repositories r
LEFT JOIN repo_preparations p ON p.repo_id = r.id
ORDER BY r.created_at, r.id`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []Repository
	for rows.Next() {
		repo, err := scanRepository(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, repo)
	}
	return out, mapSQLError(rows.Err())
}

// Delete removes a repository row. Worktrees and sessions must be deleted
// first; the foreign keys enforce that.
func (s RepoStore) Delete(ctx context.Context, id string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `DELETE FROM repositories WHERE id = ?`, id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("repository", id)
	}
	return nil
}

// UpdateDefaultBranch sets the repository's observed default branch.
func (s RepoStore) UpdateDefaultBranch(ctx context.Context, id, branch string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE repositories SET default_branch = ?, updated_at = ? WHERE id = ?`,
		branch, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("repository", id)
	}
	return nil
}

// UpdateName changes a repository's display name.
func (s RepoStore) UpdateName(ctx context.Context, id, name string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE repositories SET name = ?, updated_at = ? WHERE id = ?`,
		name, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("repository", id)
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanRepository(row rowScanner) (Repository, error) {
	var (
		repo       Repository
		createdAt  int64
		updatedAt  int64
		state      sql.NullString
		phase      sql.NullString
		detail     sql.NullString
		errorCode  sql.NullString
		errorText  sql.NullString
		firstName  sql.NullString
		firstEmail sql.NullString
		attempts   sql.NullInt64
	)
	if err := row.Scan(&repo.ID, &repo.Path, &repo.PathKey, &repo.Name,
		&repo.DefaultBranch, &createdAt, &updatedAt,
		&state, &phase, &detail, &errorCode, &errorText,
		&firstName, &firstEmail, &attempts); err != nil {
		return Repository{}, err
	}
	repo.CreatedAt = timeFromMillis(createdAt)
	repo.UpdatedAt = timeFromMillis(updatedAt)
	if state.Valid {
		repo.Preparation = &RepositoryPreparation{
			State:         PreparationState(state.String),
			Phase:         phase.String,
			Detail:        detail.String,
			ErrorCode:     errorCode.String,
			ErrorMessage:  errorText.String,
			IdentityName:  firstName.String,
			IdentityEmail: firstEmail.String,
			Attempts:      int(attempts.Int64),
		}
	}
	return repo, nil
}
