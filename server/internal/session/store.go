package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

const schemaVersion = 1

const schemaV1 = `
CREATE TABLE sessions (
  id             TEXT PRIMARY KEY NOT NULL,
  repo_id        TEXT NOT NULL,
  repo_path      TEXT NOT NULL,
  provider_id    TEXT NOT NULL,
  harness        TEXT NOT NULL,
  worktree_id    TEXT NOT NULL,
  worktree_path  TEXT NOT NULL,
  branch         TEXT NOT NULL,
  base_oid       TEXT NOT NULL,
  state          TEXT NOT NULL
    CHECK (state IN ('starting','live','exited','failed','unavailable')),
  incarnation_id TEXT,
  exit_code      INTEGER,
  exit_requested INTEGER NOT NULL DEFAULT 0 CHECK (exit_requested IN (0,1)),
  error_code     TEXT,
  error_message  TEXT,
  resume_token   TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  started_at     INTEGER,
  exited_at      INTEGER
) STRICT;
CREATE UNIQUE INDEX sessions_worktree_id_idx ON sessions (worktree_id);
CREATE UNIQUE INDEX sessions_worktree_path_idx ON sessions (worktree_path);
CREATE UNIQUE INDEX sessions_branch_idx ON sessions (branch);
CREATE UNIQUE INDEX sessions_incarnation_idx ON sessions (incarnation_id)
  WHERE incarnation_id IS NOT NULL;
CREATE INDEX sessions_repo_idx ON sessions (repo_id);
CREATE INDEX sessions_state_idx ON sessions (state);
`

type record struct {
	ID            string
	RepoID        string
	RepoPath      string
	ProviderID    string
	Harness       string
	WorktreeID    string
	WorktreePath  string
	Branch        string
	BaseOID       string
	State         State
	IncarnationID string
	ExitCode      *int
	ExitRequested bool
	Error         *SessionError
	ResumeToken   string
	CreatedAt     int64
	UpdatedAt     int64
	StartedAt     *int64
	ExitedAt      *int64
}

type store struct {
	db *sql.DB
}

func openStore(path string) (*store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{
		"PRAGMA busy_timeout=5000",
		"PRAGMA journal_mode=WAL",
		"PRAGMA synchronous=FULL",
	} {
		if _, err := db.Exec(pragma); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	st := &store{db: db}
	if err := st.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}

func (s *store) migrate() error {
	var version int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > schemaVersion {
		return fmt.Errorf("%w: found %d, supports %d", ErrSchemaNewer, version, schemaVersion)
	}
	if version == schemaVersion {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if version < 1 {
		if _, err := tx.Exec(schemaV1); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 1"); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *store) Close() error { return s.db.Close() }

func (s *store) insert(ctx context.Context, rec record) error {
	_, err := s.db.ExecContext(ctx, `
INSERT INTO sessions (
  id, repo_id, repo_path, provider_id, harness, worktree_id, worktree_path,
  branch, base_oid, state, incarnation_id, exit_code, exit_requested,
  error_code, error_message, resume_token, created_at, updated_at,
  started_at, exited_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.RepoID, rec.RepoPath, rec.ProviderID, rec.Harness,
		rec.WorktreeID, rec.WorktreePath, rec.Branch, rec.BaseOID, string(rec.State),
		nullString(rec.IncarnationID), nullInt(rec.ExitCode), boolInt(rec.ExitRequested),
		errorCode(rec.Error), errorMessage(rec.Error), nullString(rec.ResumeToken),
		rec.CreatedAt, rec.UpdatedAt, nullInt64(rec.StartedAt), nullInt64(rec.ExitedAt))
	return err
}

func (s *store) get(ctx context.Context, id string) (record, error) {
	row := s.db.QueryRowContext(ctx, `SELECT
  id, repo_id, repo_path, provider_id, harness, worktree_id, worktree_path,
  branch, base_oid, state, incarnation_id, exit_code, exit_requested,
  error_code, error_message, resume_token, created_at, updated_at,
  started_at, exited_at FROM sessions WHERE id = ?`, id)
	rec, err := scanRecord(row)
	if errors.Is(err, sql.ErrNoRows) {
		return record{}, ErrSessionNotFound
	}
	return rec, err
}

func (s *store) list(ctx context.Context) ([]record, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT
  id, repo_id, repo_path, provider_id, harness, worktree_id, worktree_path,
  branch, base_oid, state, incarnation_id, exit_code, exit_requested,
  error_code, error_message, resume_token, created_at, updated_at,
  started_at, exited_at FROM sessions ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []record
	for rows.Next() {
		rec, err := scanRecord(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanRecord(row rowScanner) (record, error) {
	var (
		rec                                               record
		state                                             string
		incarnation, errorCode, errorMessage, resumeToken sql.NullString
		exitCode                                          sql.NullInt64
		exitRequested                                     int
		startedAt, exitedAt                               sql.NullInt64
	)
	if err := row.Scan(
		&rec.ID, &rec.RepoID, &rec.RepoPath, &rec.ProviderID, &rec.Harness,
		&rec.WorktreeID, &rec.WorktreePath, &rec.Branch, &rec.BaseOID, &state,
		&incarnation, &exitCode, &exitRequested, &errorCode, &errorMessage,
		&resumeToken, &rec.CreatedAt, &rec.UpdatedAt, &startedAt, &exitedAt,
	); err != nil {
		return record{}, err
	}
	rec.State = State(state)
	rec.IncarnationID = incarnation.String
	rec.ExitRequested = exitRequested != 0
	rec.ResumeToken = resumeToken.String
	if exitCode.Valid {
		value := int(exitCode.Int64)
		rec.ExitCode = &value
	}
	if errorCode.Valid || errorMessage.Valid {
		rec.Error = &SessionError{Code: errorCode.String, Message: errorMessage.String}
	}
	if startedAt.Valid {
		value := startedAt.Int64
		rec.StartedAt = &value
	}
	if exitedAt.Valid {
		value := exitedAt.Int64
		rec.ExitedAt = &value
	}
	return rec, nil
}

func (s *store) markLive(ctx context.Context, id, incarnationID string, now int64) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE sessions
SET state = 'live', started_at = ?, updated_at = ?
WHERE id = ? AND incarnation_id = ? AND state = 'starting'`,
		now, now, id, incarnationID)
	return rowsChanged(result, err)
}

func (s *store) markTerminal(ctx context.Context, id, incarnationID string, state State, exitCode *int, requested bool, serr *SessionError, now int64) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE sessions
SET state = ?, exit_code = ?, exit_requested = ?, error_code = ?, error_message = ?,
    updated_at = ?, exited_at = ?
WHERE id = ? AND incarnation_id = ? AND state IN ('starting','live')`,
		string(state), nullInt(exitCode), boolInt(requested), errorCode(serr), errorMessage(serr),
		now, now, id, incarnationID)
	return rowsChanged(result, err)
}

func (s *store) markStarting(ctx context.Context, id, incarnationID string, now int64) (bool, error) {
	return s.markStartingWithToken(ctx, id, incarnationID, "", now)
}

func (s *store) markStartingWithToken(ctx context.Context, id, incarnationID, token string, now int64) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE sessions
SET state = 'starting', incarnation_id = ?, exit_code = NULL, exit_requested = 0,
    error_code = NULL, error_message = NULL, resume_token = ?, started_at = ?,
    exited_at = NULL, updated_at = ?
WHERE id = ? AND state IN ('exited','failed','unavailable')`,
		incarnationID, nullString(token), now, now, id)
	return rowsChanged(result, err)
}

func (s *store) setResumeToken(ctx context.Context, id, token string, now int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE sessions SET resume_token = ?, updated_at = ? WHERE id = ?`,
		nullString(token), now, id)
	return err
}

func (s *store) delete(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, id)
	return err
}

func (s *store) recoverActive(ctx context.Context, now int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE sessions
SET state = 'unavailable', incarnation_id = NULL, updated_at = ?,
    error_code = 'host_restarted',
    error_message = 'host restarted before the session terminated'
WHERE state IN ('starting','live')`, now)
	return err
}

func rowsChanged(result sql.Result, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func nullString(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func nullInt(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullInt64(value *int64) any {
	if value == nil {
		return nil
	}
	return *value
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func errorCode(err *SessionError) any {
	if err == nil {
		return nil
	}
	return err.Code
}

func errorMessage(err *SessionError) any {
	if err == nil {
		return nil
	}
	return err.Message
}

func epochMillis(t time.Time) int64 { return t.UnixNano() / int64(time.Millisecond) }

func timeFromMillis(value int64) time.Time { return time.UnixMilli(value) }
