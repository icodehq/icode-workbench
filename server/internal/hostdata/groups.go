package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// GroupWorkspaceStore reads and writes shared Bot group room workspaces on
// this host.
type GroupWorkspaceStore struct {
	q dbtx
}

const groupWorkspaceColumns = `id, name, folder, workspace_path, workspace_path_key, created_at, updated_at`

// List returns every group workspace ordered by creation time.
func (s GroupWorkspaceStore) List(ctx context.Context) ([]GroupWorkspace, error) {
	rows, err := s.q.QueryContext(ctx, `SELECT `+groupWorkspaceColumns+`
FROM group_workspaces ORDER BY created_at, id`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []GroupWorkspace
	for rows.Next() {
		rec, err := scanGroupWorkspace(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, rec)
	}
	return out, mapSQLError(rows.Err())
}

// Get returns one group workspace by ID.
func (s GroupWorkspaceStore) Get(ctx context.Context, id string) (GroupWorkspace, error) {
	row := s.q.QueryRowContext(ctx, `SELECT `+groupWorkspaceColumns+`
FROM group_workspaces WHERE id = ?`, id)
	rec, err := scanGroupWorkspace(row)
	if errors.Is(err, sql.ErrNoRows) {
		return GroupWorkspace{}, notFound("group workspace", id)
	}
	return rec, mapSQLError(err)
}

// GetByFolder returns one group workspace by folder name.
func (s GroupWorkspaceStore) GetByFolder(ctx context.Context, folder string) (GroupWorkspace, error) {
	row := s.q.QueryRowContext(ctx, `SELECT `+groupWorkspaceColumns+`
FROM group_workspaces WHERE folder = ?`, folder)
	rec, err := scanGroupWorkspace(row)
	if errors.Is(err, sql.ErrNoRows) {
		return GroupWorkspace{}, notFound("group workspace", folder)
	}
	return rec, mapSQLError(err)
}

// Insert inserts a group workspace row.
func (s GroupWorkspaceStore) Insert(ctx context.Context, rec GroupWorkspace) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO group_workspaces (`+groupWorkspaceColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.Name, rec.Folder, rec.WorkspacePath, rec.WorkspacePathKey,
		rec.CreatedAt.UnixMilli(), rec.UpdatedAt.UnixMilli())
	return mapSQLError(err)
}

// Delete removes a group workspace row.
func (s GroupWorkspaceStore) Delete(ctx context.Context, id string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `DELETE FROM group_workspaces WHERE id = ?`, id))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("group workspace", id)
	}
	return nil
}

// Touch updates updated_at without changing fields.
func (s GroupWorkspaceStore) Touch(ctx context.Context, id string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `UPDATE group_workspaces SET updated_at = ? WHERE id = ?`,
		now.UnixMilli(), id))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("group workspace", id)
	}
	return nil
}

func scanGroupWorkspace(row rowScanner) (GroupWorkspace, error) {
	var (
		rec                  GroupWorkspace
		createdAt, updatedAt int64
	)
	if err := row.Scan(&rec.ID, &rec.Name, &rec.Folder, &rec.WorkspacePath,
		&rec.WorkspacePathKey, &createdAt, &updatedAt); err != nil {
		return GroupWorkspace{}, err
	}
	rec.CreatedAt = timeFromMillis(createdAt)
	rec.UpdatedAt = timeFromMillis(updatedAt)
	return rec, nil
}
