package api

import (
	"context"
	"database/sql"
	"time"
)

// BotAuditEntry is one append-only bot management operation.
type BotAuditEntry struct {
	ID            string
	ActorHostID   string
	ActorBotID    string
	ActorChatID   string
	Action        string
	TargetHostID  string
	TargetBotID   string
	TargetGroupID string
	DetailJSON    string
	CreatedAt     time.Time
}

func (s *store) insertBotAuditEntry(ctx context.Context, rec BotAuditEntry) error {
	return insertBotAuditEntryExec(ctx, s.db, rec)
}

type sqlExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func insertBotAuditEntryTx(ctx context.Context, tx *sql.Tx, rec BotAuditEntry) error {
	return insertBotAuditEntryExec(ctx, tx, rec)
}

func insertBotAuditEntryExec(ctx context.Context, exec sqlExecer, rec BotAuditEntry) error {
	detail := rec.DetailJSON
	if detail == "" {
		detail = "{}"
	}
	_, err := exec.ExecContext(ctx, `INSERT INTO bot_audit_entries
(id, actor_host_id, actor_bot_id, actor_chat_id, action, target_host_id, target_bot_id,
 target_group_id, detail_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.ActorHostID, rec.ActorBotID, rec.ActorChatID, rec.Action,
		rec.TargetHostID, rec.TargetBotID, rec.TargetGroupID, detail, ms(rec.CreatedAt))
	return err
}

func (s *store) listBotAuditEntries(ctx context.Context, hostID, botID string, limit int) ([]BotAuditEntry, error) {
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, actor_host_id, actor_bot_id, actor_chat_id,
 action, target_host_id, target_bot_id, target_group_id, detail_json, created_at
FROM bot_audit_entries
WHERE (actor_host_id = ? AND actor_bot_id = ?) OR (target_host_id = ? AND target_bot_id = ?)
ORDER BY created_at DESC, rowid DESC
LIMIT ?`, hostID, botID, hostID, botID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]BotAuditEntry, 0)
	for rows.Next() {
		var (
			rec       BotAuditEntry
			createdAt int64
		)
		if err := rows.Scan(&rec.ID, &rec.ActorHostID, &rec.ActorBotID, &rec.ActorChatID,
			&rec.Action, &rec.TargetHostID, &rec.TargetBotID, &rec.TargetGroupID,
			&rec.DetailJSON, &createdAt); err != nil {
			return nil, err
		}
		rec.CreatedAt = timeFromMS(createdAt)
		out = append(out, rec)
	}
	return out, rows.Err()
}
