package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// SessionOwnerRuntime is the durable routing/cursor record for one live
// session owned by an icode-sessiond slot.
type SessionOwnerRuntime struct {
	SessionID      string
	IncarnationID  string
	SlotID         string
	DaemonVersion  string
	DaemonProtocol int
	RuntimeID      string
	AckedSeq       int64
	UpdatedAt      time.Time
}

// SessionOwnerStore reads and writes session_owner_runtime rows.
type SessionOwnerStore struct{ q dbtx }

func (s Store) SessionOwner() SessionOwnerStore { return SessionOwnerStore{q: s.db} }

func (s SessionOwnerStore) Upsert(ctx context.Context, rec SessionOwnerRuntime) error {
	if rec.UpdatedAt.IsZero() {
		rec.UpdatedAt = time.Now().UTC()
	}
	_, err := s.q.ExecContext(ctx, `
INSERT INTO session_owner_runtime (
  session_id, incarnation_id, slot_id, daemon_version, daemon_protocol,
  runtime_id, acked_seq, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(session_id) DO UPDATE SET
  incarnation_id = excluded.incarnation_id,
  slot_id = excluded.slot_id,
  daemon_version = excluded.daemon_version,
  daemon_protocol = excluded.daemon_protocol,
  runtime_id = excluded.runtime_id,
  updated_at = excluded.updated_at`,
		rec.SessionID, rec.IncarnationID, rec.SlotID, rec.DaemonVersion,
		rec.DaemonProtocol, rec.RuntimeID, rec.AckedSeq, epochMillis(rec.UpdatedAt))
	return mapSQLError(err)
}

func (s SessionOwnerStore) Get(ctx context.Context, sessionID string) (SessionOwnerRuntime, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT session_id, incarnation_id, slot_id, daemon_version, daemon_protocol,
       runtime_id, acked_seq, updated_at
FROM session_owner_runtime WHERE session_id = ?`, sessionID)
	var rec SessionOwnerRuntime
	var updated int64
	err := row.Scan(&rec.SessionID, &rec.IncarnationID, &rec.SlotID, &rec.DaemonVersion,
		&rec.DaemonProtocol, &rec.RuntimeID, &rec.AckedSeq, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return SessionOwnerRuntime{}, notFound("session owner runtime", sessionID)
	}
	if err != nil {
		return SessionOwnerRuntime{}, mapSQLError(err)
	}
	rec.UpdatedAt = time.UnixMilli(updated).UTC()
	return rec, nil
}

func (s SessionOwnerStore) List(ctx context.Context) ([]SessionOwnerRuntime, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT session_id, incarnation_id, slot_id, daemon_version, daemon_protocol,
       runtime_id, acked_seq, updated_at
FROM session_owner_runtime ORDER BY session_id`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []SessionOwnerRuntime
	for rows.Next() {
		var rec SessionOwnerRuntime
		var updated int64
		if err := rows.Scan(&rec.SessionID, &rec.IncarnationID, &rec.SlotID, &rec.DaemonVersion,
			&rec.DaemonProtocol, &rec.RuntimeID, &rec.AckedSeq, &updated); err != nil {
			return nil, mapSQLError(err)
		}
		rec.UpdatedAt = time.UnixMilli(updated).UTC()
		out = append(out, rec)
	}
	return out, mapSQLError(rows.Err())
}

func (s SessionOwnerStore) UpdateAck(ctx context.Context, sessionID, incarnationID string, seq int64, now time.Time) error {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	_, err := s.q.ExecContext(ctx, `
UPDATE session_owner_runtime SET acked_seq = CASE WHEN acked_seq < ? THEN ? ELSE acked_seq END,
       updated_at = ? WHERE session_id = ? AND incarnation_id = ?`,
		seq, seq, epochMillis(now), sessionID, incarnationID)
	return mapSQLError(err)
}

func (s SessionOwnerStore) Delete(ctx context.Context, sessionID string) error {
	_, err := s.q.ExecContext(ctx, `DELETE FROM session_owner_runtime WHERE session_id = ?`, sessionID)
	return mapSQLError(err)
}
