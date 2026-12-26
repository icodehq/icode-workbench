package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// SessionStore reads and writes sessions.
type SessionStore struct {
	q dbtx
}

// Insert inserts a session.
func (s SessionStore) Insert(ctx context.Context, session Session) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO sessions (
  id, worktree_id, bot_id, group_id, bot_home, archived, title, kind, harness, provider_id, approval_mode, cwd, state, incarnation_id,
  exit_code, exit_requested, error_code, error_message, resume_token, attention_acked_at,
  created_at, updated_at, started_at, exited_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		session.ID, nullString(session.WorktreeID), nullString(session.BotID), session.GroupID, boolInt(session.BotHome), boolInt(session.Archived),
		session.Title, kindOrDefault(session.Kind), session.Harness,
		nullString(session.ProviderID), approvalModeOrDefault(session.ApprovalMode), session.Cwd, string(session.State), nullString(session.IncarnationID),
		nullInt(session.ExitCode), boolInt(session.ExitRequested),
		errorCode(session.Error), errorMessage(session.Error),
		nullString(session.ResumeToken), nullTime(session.AttentionAckedAt),
		epochMillis(session.CreatedAt), epochMillis(session.UpdatedAt),
		nullTime(session.StartedAt), nullTime(session.ExitedAt))
	return mapSQLError(err)
}

// Get returns a session by ID.
func (s SessionStore) Get(ctx context.Context, id string) (Session, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions WHERE id = ?`, id)
	session, err := scanSession(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, notFound("session", id)
	}
	return session, mapSQLError(err)
}

// ListAll returns every session ordered by creation time.
func (s SessionStore) ListAll(ctx context.Context) ([]Session, error) {
	return s.list(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions ORDER BY created_at, id`)
}

// ListByWorktree returns the sessions attached to a worktree.
func (s SessionStore) ListByWorktree(ctx context.Context, worktreeID string) ([]Session, error) {
	return s.list(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions WHERE worktree_id = ? ORDER BY created_at, id`, worktreeID)
}

// ListByBot returns a Bot's active (non-archived) chat sessions, Home first.
func (s SessionStore) ListByBot(ctx context.Context, botID string) ([]Session, error) {
	return s.list(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions WHERE bot_id = ? AND archived = 0 AND group_id = '' ORDER BY bot_home DESC, created_at, id`, botID)
}

// ListAllByBot returns every chat attached to a Bot, including archived rows.
// Bot deletion and workspace-change checks use it so hidden history is not
// orphaned or forgotten.
func (s SessionStore) ListAllByBot(ctx context.Context, botID string) ([]Session, error) {
	return s.list(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions WHERE bot_id = ? ORDER BY bot_home DESC, created_at, id`, botID)
}

// ListByBotGroup returns every seat session for one Bot in one group room.
func (s SessionStore) ListByBotGroup(ctx context.Context, botID, groupID string) ([]Session, error) {
	return s.list(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions WHERE bot_id = ? AND group_id = ? ORDER BY created_at, id`, botID, groupID)
}

// ListByGroup returns every seat session in a group room on this host.
func (s SessionStore) ListByGroup(ctx context.Context, groupID string) ([]Session, error) {
	return s.list(ctx, `
SELECT id, COALESCE(worktree_id, '') AS worktree_id, COALESCE(bot_id, '') AS bot_id, group_id, bot_home, archived,
       title, kind, harness, COALESCE(provider_id, '') AS provider_id, approval_mode, cwd, state, incarnation_id,
       exit_code, exit_requested, error_code, error_message, resume_token,
       attention_acked_at, created_at, updated_at, started_at, exited_at
FROM sessions WHERE group_id = ? ORDER BY created_at, id`, groupID)
}

func (s SessionStore) list(ctx context.Context, query string, args ...any) ([]Session, error) {
	rows, err := s.q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []Session
	for rows.Next() {
		session, err := scanSession(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, session)
	}
	return out, mapSQLError(rows.Err())
}

// MarkLive transitions a starting incarnation to live.
func (s SessionStore) MarkLive(ctx context.Context, id, incarnationID string, now time.Time) (bool, error) {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions
SET state = 'live', started_at = ?, updated_at = ?
WHERE id = ? AND incarnation_id = ? AND state = 'starting'`,
		epochMillis(now), epochMillis(now), id, incarnationID))
	return ok, err
}

// MarkTerminal transitions a starting or live incarnation to a terminal state.
func (s SessionStore) MarkTerminal(ctx context.Context, id, incarnationID string, state SessionState, exitCode *int, requested bool, sessionErr *SessionError, now time.Time) (bool, error) {
	if !state.Terminal() {
		return false, fmt.Errorf("%w: session terminal state must be exited, failed, or unavailable", ErrInvalidState)
	}
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions
SET state = ?, exit_code = ?, exit_requested = ?, error_code = ?, error_message = ?,
    updated_at = ?, exited_at = ?
WHERE id = ? AND incarnation_id = ? AND state IN ('starting','live')`,
		string(state), nullInt(exitCode), boolInt(requested),
		errorCode(sessionErr), errorMessage(sessionErr),
		epochMillis(now), epochMillis(now), id, incarnationID))
	return ok, err
}

// MarkStarting transitions a terminal session to a new starting incarnation.
func (s SessionStore) MarkStarting(ctx context.Context, id, incarnationID, token string, now time.Time) (bool, error) {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions
SET state = 'starting', incarnation_id = ?, exit_code = NULL, exit_requested = 0,
    error_code = NULL, error_message = NULL, resume_token = ?, started_at = ?,
    exited_at = NULL, updated_at = ?
WHERE id = ? AND state IN ('exited','failed','unavailable')`,
		incarnationID, nullString(token), epochMillis(now), epochMillis(now), id))
	return ok, err
}

// SetResumeToken updates the last known resume token.
func (s SessionStore) SetResumeToken(ctx context.Context, id, token string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions SET resume_token = ?, updated_at = ? WHERE id = ?`,
		nullString(token), epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("session", id)
	}
	return nil
}

// SetAttentionAcked records that a person acknowledged a session's terminal
// attention (failure or unexpected exit).
func (s SessionStore) SetAttentionAcked(ctx context.Context, id string, at time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions SET attention_acked_at = ? WHERE id = ?`,
		epochMillis(at), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("session", id)
	}
	return nil
}

// AcknowledgeTerminal marks every already-ended session as acknowledged. The
// host calls it at startup so historical rows (including migrated sessions)
// never raise attention when the app opens.
func (s SessionStore) AcknowledgeTerminal(ctx context.Context, at time.Time) (int64, error) {
	result, err := s.q.ExecContext(ctx, `
UPDATE sessions SET attention_acked_at = ?
WHERE state IN ('exited','failed','unavailable')`, epochMillis(at))
	if err != nil {
		return 0, mapSQLError(err)
	}
	return result.RowsAffected()
}

// SetArchived hides or restores a session without deleting its row.
func (s SessionStore) SetArchived(ctx context.Context, id string, archived bool, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions SET archived = ?, updated_at = ? WHERE id = ?`,
		boolInt(archived), epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("session", id)
	}
	return nil
}

// UpdateTitle changes a session's display title.
func (s SessionStore) UpdateTitle(ctx context.Context, id, title string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?`,
		title, epochMillis(now), id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("session", id)
	}
	return nil
}

// Delete removes a session.
func (s SessionStore) Delete(ctx context.Context, id string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, id))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("session", id)
	}
	return nil
}

// RecoverActive marks sessions left starting or live by a previous host
// process as unavailable. It returns the number of recovered rows.
func (s SessionStore) RecoverActive(ctx context.Context, now time.Time) (int64, error) {
	result, err := s.q.ExecContext(ctx, `
UPDATE sessions
SET state = 'unavailable', incarnation_id = NULL, updated_at = ?,
    error_code = 'host_restarted',
    error_message = 'host restarted before the session terminated'
WHERE state IN ('starting','live')`, epochMillis(now))
	if err != nil {
		return 0, mapSQLError(err)
	}
	return result.RowsAffected()
}

// approvalModeOrDefault keeps the storage layer independent of the approval
// vocabulary package. The CHECK constraint rejects anything except the two
// wire values.
func approvalModeOrDefault(value string) string {
	if value == "" {
		return "default"
	}
	return value
}

func kindOrDefault(value SessionKind) SessionKind {
	if value == "" {
		return SessionKindTerminal
	}
	return value
}

func sessionKindOrDefault(value string) SessionKind {
	switch SessionKind(value) {
	case SessionKindChat:
		return SessionKindChat
	default:
		return SessionKindTerminal
	}
}

func scanSession(row rowScanner) (Session, error) {
	var (
		session                              Session
		state, approvalMode, kind            string
		incarnation, errorCode, errorMessage sql.NullString
		resumeToken                          sql.NullString
		exitCode                             sql.NullInt64
		exitRequested                        int
		botHome, archived                    int
		attentionAckedAt                     sql.NullInt64
		createdAt, updatedAt                 int64
		startedAt, exitedAt                  sql.NullInt64
	)
	if err := row.Scan(&session.ID, &session.WorktreeID, &session.BotID, &session.GroupID, &botHome, &archived,
		&session.Title, &kind, &session.Harness, &session.ProviderID, &approvalMode, &session.Cwd, &state, &incarnation,
		&exitCode, &exitRequested, &errorCode, &errorMessage, &resumeToken,
		&attentionAckedAt, &createdAt, &updatedAt, &startedAt, &exitedAt); err != nil {
		return Session{}, err
	}
	session.BotHome = botHome != 0
	session.Archived = archived != 0
	session.ApprovalMode = approvalModeOrDefault(approvalMode)
	session.Kind = sessionKindOrDefault(kind)
	session.State = SessionState(state)
	session.IncarnationID = incarnation.String
	session.ExitRequested = exitRequested != 0
	session.ResumeToken = resumeToken.String
	if exitCode.Valid {
		value := int(exitCode.Int64)
		session.ExitCode = &value
	}
	if errorCode.Valid || errorMessage.Valid {
		session.Error = &SessionError{Code: errorCode.String, Message: errorMessage.String}
	}
	session.CreatedAt = timeFromMillis(createdAt)
	session.UpdatedAt = timeFromMillis(updatedAt)
	if startedAt.Valid {
		value := timeFromMillis(startedAt.Int64)
		session.StartedAt = &value
	}
	if exitedAt.Valid {
		value := timeFromMillis(exitedAt.Int64)
		session.ExitedAt = &value
	}
	if attentionAckedAt.Valid {
		value := timeFromMillis(attentionAckedAt.Int64)
		session.AttentionAckedAt = &value
	}
	return session, nil
}
