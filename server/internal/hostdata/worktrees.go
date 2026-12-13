package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// WorktreeStore reads and writes worktrees.
type WorktreeStore struct {
	q dbtx
}

// Insert inserts a worktree.
func (s WorktreeStore) Insert(ctx context.Context, worktree Worktree) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO worktrees (
  id, repo_id, kind, path, path_key, branch, base_ref, base_oid,
  state, state_detail, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		worktree.ID, worktree.RepoID, string(worktree.Kind), worktree.Path,
		worktree.PathKey, worktree.Branch, worktree.BaseRef, worktree.BaseOID,
		string(worktree.State), worktree.StateDetail,
		epochMillis(worktree.CreatedAt), epochMillis(worktree.UpdatedAt))
	return mapSQLError(err)
}

// Get returns a worktree by ID.
func (s WorktreeStore) Get(ctx context.Context, id string) (Worktree, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT id, repo_id, kind, path, path_key, branch, base_ref, base_oid,
       state, state_detail, created_at, updated_at
FROM worktrees WHERE id = ?`, id)
	worktree, err := scanWorktree(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Worktree{}, notFound("worktree", id)
	}
	return worktree, mapSQLError(err)
}

// GetByPathKey returns a worktree by its normalized path key.
func (s WorktreeStore) GetByPathKey(ctx context.Context, pathKey string) (Worktree, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT id, repo_id, kind, path, path_key, branch, base_ref, base_oid,
       state, state_detail, created_at, updated_at
FROM worktrees WHERE path_key = ?`, pathKey)
	worktree, err := scanWorktree(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Worktree{}, notFound("worktree", pathKey)
	}
	return worktree, mapSQLError(err)
}

// ListByRepo returns a repository's worktrees.
func (s WorktreeStore) ListByRepo(ctx context.Context, repoID string) ([]Worktree, error) {
	return s.list(ctx, `
SELECT id, repo_id, kind, path, path_key, branch, base_ref, base_oid,
       state, state_detail, created_at, updated_at
FROM worktrees WHERE repo_id = ? ORDER BY created_at, id`, repoID)
}

// ListAll returns every worktree.
func (s WorktreeStore) ListAll(ctx context.Context) ([]Worktree, error) {
	return s.list(ctx, `
SELECT id, repo_id, kind, path, path_key, branch, base_ref, base_oid,
       state, state_detail, created_at, updated_at
FROM worktrees ORDER BY repo_id, created_at, id`)
}

func (s WorktreeStore) list(ctx context.Context, query string, args ...any) ([]Worktree, error) {
	rows, err := s.q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []Worktree
	for rows.Next() {
		worktree, err := scanWorktree(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, worktree)
	}
	return out, mapSQLError(rows.Err())
}

// UpdateState sets a worktree's state and detail unconditionally.
func (s WorktreeStore) UpdateState(ctx context.Context, id string, state WorktreeState, detail string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE worktrees SET state = ?, state_detail = ?, updated_at = ? WHERE id = ?`,
		string(state), detail, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("worktree", id)
	}
	return nil
}

// UpdateStateCAS transitions a worktree only when its current state is one of
// from. It reports whether a row changed.
func (s WorktreeStore) UpdateStateCAS(ctx context.Context, id string, from []WorktreeState, to WorktreeState, detail string, now time.Time) (bool, error) {
	if len(from) == 0 {
		return false, fmt.Errorf("hostdata: empty worktree state set")
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(from)), ",")
	args := make([]any, 0, 4+len(from))
	args = append(args, string(to), detail, epochMillis(now), id)
	for _, state := range from {
		args = append(args, string(state))
	}
	ok, err := rowsAffected(s.q.ExecContext(ctx, fmt.Sprintf(`
UPDATE worktrees SET state = ?, state_detail = ?, updated_at = ?
WHERE id = ? AND state IN (%s)`, placeholders), args...))
	return ok, err
}

// UpdateReady marks a worktree ready with its observed branch and base commit.
func (s WorktreeStore) UpdateReady(ctx context.Context, id, branch, baseRef, baseOID string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE worktrees
SET branch = ?, base_ref = ?, base_oid = ?, state = 'ready', state_detail = '', updated_at = ?
WHERE id = ?`,
		branch, baseRef, baseOID, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("worktree", id)
	}
	return nil
}

// UpdateBranch refreshes a worktree's observed branch.
func (s WorktreeStore) UpdateBranch(ctx context.Context, id, branch string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE worktrees SET branch = ?, updated_at = ? WHERE id = ?`,
		branch, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("worktree", id)
	}
	return nil
}

// UpdatePath rewrites a worktree's stored checkout path and its normalized
// path key. Storage migration uses it after moving the worktree directory.
func (s WorktreeStore) UpdatePath(ctx context.Context, id, path, pathKey string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE worktrees SET path = ?, path_key = ?, updated_at = ? WHERE id = ?`,
		path, pathKey, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("worktree", id)
	}
	return nil
}

// Delete removes a worktree. Sessions must be removed first; the foreign key
// enforces that.
func (s WorktreeStore) Delete(ctx context.Context, id string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `DELETE FROM worktrees WHERE id = ?`, id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("worktree", id)
	}
	return nil
}

// CountSessions returns how many sessions reference a worktree.
func (s WorktreeStore) CountSessions(ctx context.Context, worktreeID string) (int, error) {
	var count int
	if err := s.q.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM sessions WHERE worktree_id = ?`, worktreeID).Scan(&count); err != nil {
		return 0, mapSQLError(err)
	}
	return count, nil
}

func scanWorktree(row rowScanner) (Worktree, error) {
	var (
		worktree  Worktree
		kind      string
		state     string
		createdAt int64
		updatedAt int64
	)
	if err := row.Scan(&worktree.ID, &worktree.RepoID, &kind, &worktree.Path,
		&worktree.PathKey, &worktree.Branch, &worktree.BaseRef, &worktree.BaseOID,
		&state, &worktree.StateDetail, &createdAt, &updatedAt); err != nil {
		return Worktree{}, err
	}
	worktree.Kind = WorktreeKind(kind)
	worktree.State = WorktreeState(state)
	worktree.CreatedAt = timeFromMillis(createdAt)
	worktree.UpdatedAt = timeFromMillis(updatedAt)
	return worktree, nil
}
