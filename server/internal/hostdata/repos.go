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
SELECT id, path, path_key, name, default_branch, created_at, updated_at
FROM repositories WHERE id = ?`, id)
	repo, err := scanRepository(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Repository{}, notFound("repository", id)
	}
	return repo, mapSQLError(err)
}

// GetByPathKey returns a repository by its normalized path key.
func (s RepoStore) GetByPathKey(ctx context.Context, pathKey string) (Repository, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT id, path, path_key, name, default_branch, created_at, updated_at
FROM repositories WHERE path_key = ?`, pathKey)
	repo, err := scanRepository(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Repository{}, notFound("repository", pathKey)
	}
	return repo, mapSQLError(err)
}

// List returns every repository ordered by creation time.
func (s RepoStore) List(ctx context.Context) ([]Repository, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT id, path, path_key, name, default_branch, created_at, updated_at
FROM repositories ORDER BY created_at, id`)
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
		repo      Repository
		createdAt int64
		updatedAt int64
	)
	if err := row.Scan(&repo.ID, &repo.Path, &repo.PathKey, &repo.Name,
		&repo.DefaultBranch, &createdAt, &updatedAt); err != nil {
		return Repository{}, err
	}
	repo.CreatedAt = timeFromMillis(createdAt)
	repo.UpdatedAt = timeFromMillis(updatedAt)
	return repo, nil
}
