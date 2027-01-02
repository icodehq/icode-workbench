package api

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// BotGroupWorkerLink ties a BotDispatch to the room turn that started it.
// Worker reports wake the member in the originating room post, and turn
// snapshots render the worker card under that turn.
type BotGroupWorkerLink struct {
	DispatchID string
	GroupID    string
	PostID     string
	TurnID     string
	MemberID   string
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

const botGroupWorkerLinkColumns = `dispatch_id, group_id, post_id, turn_id, member_id, created_at, updated_at`

func scanBotGroupWorkerLink(row interface{ Scan(...any) error }) (BotGroupWorkerLink, error) {
	var (
		rec                  BotGroupWorkerLink
		createdAt, updatedAt int64
	)
	if err := row.Scan(&rec.DispatchID, &rec.GroupID, &rec.PostID, &rec.TurnID,
		&rec.MemberID, &createdAt, &updatedAt); err != nil {
		return BotGroupWorkerLink{}, err
	}
	rec.CreatedAt = timeFromMS(createdAt)
	rec.UpdatedAt = timeFromMS(updatedAt)
	return rec, nil
}

func (s *store) upsertBotGroupWorkerLink(ctx context.Context, rec BotGroupWorkerLink) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_worker_links (`+botGroupWorkerLinkColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(dispatch_id) DO UPDATE SET
  group_id = excluded.group_id,
  post_id = excluded.post_id,
  turn_id = excluded.turn_id,
  member_id = excluded.member_id,
  updated_at = excluded.updated_at`,
		rec.DispatchID, rec.GroupID, rec.PostID, rec.TurnID, rec.MemberID,
		ms(rec.CreatedAt), ms(rec.UpdatedAt))
	return err
}

func (s *store) getBotGroupWorkerLink(ctx context.Context, dispatchID string) (BotGroupWorkerLink, bool, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botGroupWorkerLinkColumns+`
FROM bot_group_worker_links WHERE dispatch_id = ?`, dispatchID)
	rec, err := scanBotGroupWorkerLink(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotGroupWorkerLink{}, false, nil
	}
	if err != nil {
		return BotGroupWorkerLink{}, false, err
	}
	return rec, true, nil
}

func (s *store) listBotGroupWorkerLinksForTurnIDs(ctx context.Context, turnIDs []string) ([]BotGroupWorkerLink, error) {
	if len(turnIDs) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupWorkerLinkColumns+`
FROM bot_group_worker_links WHERE turn_id IN (`+sqlPlaceholders(len(turnIDs))+`)
ORDER BY created_at, dispatch_id`, stringArgs(turnIDs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupWorkerLink
	for rows.Next() {
		rec, err := scanBotGroupWorkerLink(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupWorkerLinksForGroup(ctx context.Context, groupID string) ([]BotGroupWorkerLink, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupWorkerLinkColumns+`
FROM bot_group_worker_links WHERE group_id = ? ORDER BY created_at, dispatch_id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupWorkerLink
	for rows.Next() {
		rec, err := scanBotGroupWorkerLink(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// findActiveGroupTurnForSession returns the room turn currently running for a
// seat session, so a worker started from the Bot CLI links back to its post.
// It returns ok=false when the session is not an active group-room turn (for
// example the Bot's own Home Chat).
func (s *store) findActiveGroupTurnForSession(ctx context.Context, sessionID string) (BotGroupWorkerLink, bool, error) {
	if sessionID == "" {
		return BotGroupWorkerLink{}, false, nil
	}
	row := s.db.QueryRowContext(ctx, `SELECT t.post_id, t.id, t.group_id, t.member_id
FROM bot_group_turns t
JOIN bot_group_members m ON m.id = t.member_id
JOIN bot_groups g ON g.id = t.group_id
WHERE m.session_id = ? AND m.removed_at IS NULL AND g.stopped = 0
  AND t.status IN ('delivering','running')
ORDER BY t.updated_at DESC, t.id DESC LIMIT 1`, sessionID)
	var rec BotGroupWorkerLink
	if err := row.Scan(&rec.PostID, &rec.TurnID, &rec.GroupID, &rec.MemberID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return BotGroupWorkerLink{}, false, nil
		}
		return BotGroupWorkerLink{}, false, err
	}
	return rec, true, nil
}
