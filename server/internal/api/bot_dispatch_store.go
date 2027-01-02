package api

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// BotCLITokenRecord is one signed bot CLI token tracked for revocation.
type BotCLITokenRecord struct {
	ID        string
	HostID    string
	BotID     string
	ChatID    string
	CreatedAt time.Time
	ExpiresAt time.Time
	RevokedAt *time.Time
}

// BotDispatch is one asynchronous repository worker owned by a Bot.
type BotDispatch struct {
	ID             string
	BotHostID      string
	BotID          string
	BotChatID      string
	TargetHostID   string
	RepoID         string
	RepoName       string
	WorktreeID     string
	WorktreePath   string
	Branch         string
	SessionID      string
	TurnID         string
	Title          string
	Prompt         string
	Harness        string
	ProviderID     string
	PermissionMode string
	Model          string
	// Placement is "new" when the worker created its worktree or "existing"
	// when it started in a shared managed worktree.
	Placement      string
	Status         string
	Report         string
	Error          string
	WaitReason     string
	PendingRequest string
	WaitNotified   bool
	FilesChanged   int
	Additions      int
	Deletions      int
	CreatedAt      time.Time
	UpdatedAt      time.Time
	EndedAt        *time.Time
	CleanedAt      *time.Time
	AutoCleaned    bool
}

// BotMail is one pending report notification for a Bot chat.
type BotMail struct {
	ID          string
	DispatchID  string
	BotHostID   string
	BotID       string
	ChatID      string
	Kind        string
	Body        string
	State       string
	Error       string
	CreatedAt   time.Time
	DeliveredAt *time.Time
	WakeTurnID  string
}

// BotWorkerReceipt is one durable worker receipt waiting to be appended to a
// Bot chat or worker transcript.
type BotWorkerReceipt struct {
	DispatchID      string
	RequestID       string
	TargetHostID    string
	TargetSessionID string
	Payload         string
	State           string
	Error           string
	CreatedAt       time.Time
	DeliveredAt     *time.Time
}

const (
	botDispatchStarting  = "starting"
	botDispatchRunning   = "running"
	botDispatchWaiting   = "waiting"
	botDispatchCompleted = "completed"
	botDispatchFailed    = "failed"
	botDispatchStopped   = "stopped"

	botMailPending   = "pending"
	botMailDelivered = "delivered"
	botMailDropped   = "dropped"

	workerPlacementNew      = "new"
	workerPlacementExisting = "existing"
)

func normalizeWorkerPlacement(value string) string {
	if value == workerPlacementExisting {
		return workerPlacementExisting
	}
	return workerPlacementNew
}

func ms(t time.Time) int64 { return t.UnixMilli() }

func timeFromMS(value int64) time.Time { return time.UnixMilli(value).UTC() }

func msTime(value sql.NullInt64) *time.Time {
	if !value.Valid {
		return nil
	}
	t := timeFromMS(value.Int64)
	return &t
}

func (s *store) insertBotCLIToken(ctx context.Context, rec BotCLITokenRecord) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_cli_tokens
(id, host_id, bot_id, chat_id, created_at, expires_at, revoked_at)
VALUES (?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.HostID, rec.BotID, rec.ChatID, ms(rec.CreatedAt), ms(rec.ExpiresAt), msTimePtr(rec.RevokedAt))
	return err
}

func msTimePtr(value *time.Time) any {
	if value == nil {
		return nil
	}
	return value.UnixMilli()
}

func (s *store) revokeBotCLITokensForChat(ctx context.Context, hostID, botID, chatID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_cli_tokens SET revoked_at = ?
WHERE host_id = ? AND bot_id = ? AND chat_id = ? AND revoked_at IS NULL`,
		ms(now), hostID, botID, chatID)
	return err
}

func (s *store) revokeBotCLITokensForBot(ctx context.Context, hostID, botID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_cli_tokens SET revoked_at = ?
WHERE host_id = ? AND bot_id = ? AND revoked_at IS NULL`, ms(now), hostID, botID)
	return err
}

func (s *store) revokeBotCLITokensForHost(ctx context.Context, hostID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_cli_tokens SET revoked_at = ?
WHERE host_id = ? AND revoked_at IS NULL`, ms(now), hostID)
	return err
}

func (s *store) botCLITokenByID(ctx context.Context, id string) (BotCLITokenRecord, error) {
	row := s.db.QueryRowContext(ctx, `SELECT t.id, t.host_id, t.bot_id, t.chat_id, t.created_at, t.expires_at, t.revoked_at
FROM bot_cli_tokens t JOIN hosts h ON h.id = t.host_id
WHERE t.id = ? AND h.revoked_at IS NULL`, id)
	var (
		rec                BotCLITokenRecord
		createdAt, expires int64
		revoked            sql.NullInt64
	)
	if err := row.Scan(&rec.ID, &rec.HostID, &rec.BotID, &rec.ChatID, &createdAt, &expires, &revoked); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return BotCLITokenRecord{}, ErrNotFound
		}
		return BotCLITokenRecord{}, err
	}
	rec.CreatedAt = timeFromMS(createdAt)
	rec.ExpiresAt = timeFromMS(expires)
	rec.RevokedAt = msTime(revoked)
	return rec, nil
}

func (s *store) insertBotDispatch(ctx context.Context, rec BotDispatch) error {
	if rec.Placement == "" {
		rec.Placement = workerPlacementNew
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_dispatches
(id, bot_host_id, bot_id, bot_chat_id, target_host_id, repo_id, repo_name,
 worktree_id, worktree_path, branch, session_id, turn_id, title, prompt,
 harness, provider_id, permission_mode, model, placement, status, report, error,
 wait_reason, pending_request, wait_notified, files_changed, additions, deletions,
 created_at, updated_at, ended_at, auto_cleaned)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.BotHostID, rec.BotID, rec.BotChatID, rec.TargetHostID, rec.RepoID, rec.RepoName,
		rec.WorktreeID, rec.WorktreePath, rec.Branch, rec.SessionID, rec.TurnID, rec.Title, rec.Prompt,
		rec.Harness, rec.ProviderID, rec.PermissionMode, rec.Model, rec.Placement, rec.Status, rec.Report, rec.Error,
		rec.WaitReason, rec.PendingRequest, boolInt(rec.WaitNotified),
		rec.FilesChanged, rec.Additions, rec.Deletions,
		ms(rec.CreatedAt), ms(rec.UpdatedAt), msTimePtr(rec.EndedAt), boolInt(rec.AutoCleaned))
	return err
}

const botDispatchColumns = `id, bot_host_id, bot_id, bot_chat_id, target_host_id, repo_id, repo_name,
 worktree_id, worktree_path, branch, session_id, turn_id, title, prompt,
 harness, provider_id, permission_mode, model, placement, status, report, error,
 wait_reason, pending_request, wait_notified, files_changed, additions, deletions,
 created_at, updated_at, ended_at, cleaned_at, auto_cleaned`

func scanBotDispatch(row interface{ Scan(...any) error }) (BotDispatch, error) {
	var (
		rec                  BotDispatch
		waitNotified         int
		createdAt, updatedAt int64
		endedAt              sql.NullInt64
		cleanedAt            int64
		autoCleaned          int
	)
	if err := row.Scan(&rec.ID, &rec.BotHostID, &rec.BotID, &rec.BotChatID, &rec.TargetHostID,
		&rec.RepoID, &rec.RepoName, &rec.WorktreeID, &rec.WorktreePath, &rec.Branch,
		&rec.SessionID, &rec.TurnID, &rec.Title, &rec.Prompt, &rec.Harness, &rec.ProviderID,
		&rec.PermissionMode, &rec.Model, &rec.Placement, &rec.Status, &rec.Report, &rec.Error,
		&rec.WaitReason, &rec.PendingRequest, &waitNotified,
		&rec.FilesChanged, &rec.Additions, &rec.Deletions,
		&createdAt, &updatedAt, &endedAt, &cleanedAt, &autoCleaned); err != nil {
		return BotDispatch{}, err
	}
	rec.WaitNotified = waitNotified != 0
	rec.CreatedAt = timeFromMS(createdAt)
	rec.UpdatedAt = timeFromMS(updatedAt)
	rec.EndedAt = msTime(endedAt)
	rec.Placement = normalizeWorkerPlacement(rec.Placement)
	rec.AutoCleaned = autoCleaned != 0
	if cleanedAt > 0 {
		cleaned := timeFromMS(cleanedAt)
		rec.CleanedAt = &cleaned
	}
	return rec, nil
}

func (s *store) getBotDispatch(ctx context.Context, id string) (BotDispatch, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botDispatchColumns+` FROM bot_dispatches WHERE id = ?`, id)
	rec, err := scanBotDispatch(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotDispatch{}, ErrNotFound
	}
	return rec, err
}

func (s *store) listBotDispatchesForBot(ctx context.Context, hostID, botID string, limit int) ([]BotDispatch, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botDispatchColumns+` FROM bot_dispatches
WHERE bot_host_id = ? AND bot_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, hostID, botID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotDispatch
	for rows.Next() {
		rec, err := scanBotDispatch(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// listBotDispatchesByIDs loads dispatches referenced by room turn/worker
// links in chunks so SQLite's variable limit is never exceeded.
func (s *store) listBotDispatchesByIDs(ctx context.Context, ids []string) ([]BotDispatch, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	out := make([]BotDispatch, 0, len(ids))
	for start := 0; start < len(ids); start += 400 {
		end := start + 400
		if end > len(ids) {
			end = len(ids)
		}
		chunk := ids[start:end]
		rows, err := s.db.QueryContext(ctx, `SELECT `+botDispatchColumns+` FROM bot_dispatches
WHERE id IN (`+sqlPlaceholders(len(chunk))+`)`, stringArgs(chunk)...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			rec, err := scanBotDispatch(rows)
			if err != nil {
				_ = rows.Close()
				return nil, err
			}
			out = append(out, rec)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}
	return out, nil
}

func (s *store) listActiveBotDispatches(ctx context.Context) ([]BotDispatch, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botDispatchColumns+` FROM bot_dispatches
WHERE status IN ('starting','running','waiting') ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotDispatch
	for rows.Next() {
		rec, err := scanBotDispatch(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) countActiveBotDispatches(ctx context.Context, hostID, botID string) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM bot_dispatches
WHERE bot_host_id = ? AND bot_id = ? AND status IN ('starting','running','waiting')`, hostID, botID).Scan(&count)
	return count, err
}

func (s *store) markBotDispatchRunning(ctx context.Context, id, worktreeID, worktreePath, branch, sessionID, turnID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'running',
worktree_id = ?, worktree_path = ?, branch = ?, session_id = ?, turn_id = ?,
wait_reason = '', pending_request = '', wait_notified = 0, updated_at = ? WHERE id = ?`,
		worktreeID, worktreePath, branch, sessionID, turnID, ms(now), id)
	return err
}

func (s *store) markBotDispatchSend(ctx context.Context, id, turnID string, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'running', turn_id = ?,
error = '', wait_reason = '', pending_request = '', wait_notified = 0, ended_at = NULL, updated_at = ?
WHERE id = ? AND status IN ('completed','failed','stopped')`, turnID, ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *store) markBotDispatchWaiting(ctx context.Context, id, reason, pendingRequest string, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'waiting',
wait_notified = CASE WHEN wait_reason = ? AND pending_request = ? THEN wait_notified ELSE 0 END,
wait_reason = ?, pending_request = ?, updated_at = ? WHERE id = ? AND status IN ('running','waiting')`,
		reason, pendingRequest, reason, pendingRequest, ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *store) markBotDispatchActive(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'running',
wait_reason = '', pending_request = '', wait_notified = 0, updated_at = ? WHERE id = ? AND status = 'waiting'`, ms(now), id)
	return err
}

func (s *store) markBotDispatchWaitNotified(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET wait_notified = 1, updated_at = ?
WHERE id = ? AND status = 'waiting'`, ms(now), id)
	return err
}

func (s *store) setBotDispatchPendingRequest(ctx context.Context, id, pendingRequest string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET pending_request = ?, updated_at = ?
WHERE id = ? AND status = 'waiting'`, pendingRequest, ms(now), id)
	return err
}

func (s *store) setBotDispatchStats(ctx context.Context, id string, files, additions, deletions int) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET files_changed = ?, additions = ?, deletions = ?
WHERE id = ?`, files, additions, deletions, id)
	return err
}

func (s *store) finishBotDispatch(ctx context.Context, id, status, report, errText string, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = ?, report = ?, error = ?,
wait_reason = '', pending_request = '', wait_notified = 0, ended_at = ?, updated_at = ?
WHERE id = ? AND status IN ('running','waiting')`,
		status, report, errText, ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *store) stopBotDispatch(ctx context.Context, id string, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'stopped',
wait_reason = '', pending_request = '', wait_notified = 0, ended_at = ?, updated_at = ?
WHERE id = ? AND status IN ('starting','running','waiting')`, ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *store) markBotDispatchCleaned(ctx context.Context, id string, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET cleaned_at = ?, updated_at = ?
WHERE id = ? AND cleaned_at = 0 AND status IN ('completed','failed','stopped')`,
		ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// markBotDispatchAutoCleaned records an unattended cleanup of a worker-created
// worktree. Only settled, uncleaned, new-placement workers are eligible.
func (s *store) markBotDispatchAutoCleaned(ctx context.Context, id string, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches
SET cleaned_at = ?, auto_cleaned = 1, updated_at = ?
WHERE id = ? AND cleaned_at = 0 AND placement = 'new' AND status IN ('completed','failed','stopped')`,
		ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// listAutoCleanBotDispatches returns settled worker-created dispatches whose
// grace period has elapsed and that have not been cleaned yet.
func (s *store) listAutoCleanBotDispatches(ctx context.Context, cutoff time.Time, limit int) ([]BotDispatch, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botDispatchColumns+` FROM bot_dispatches
WHERE cleaned_at = 0 AND placement = 'new' AND worktree_id != ''
  AND status IN ('completed','failed','stopped')
  AND COALESCE(NULLIF(ended_at, 0), NULLIF(updated_at, 0), created_at) <= ?
ORDER BY created_at, id LIMIT ?`, ms(cutoff), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotDispatch
	for rows.Next() {
		rec, err := scanBotDispatch(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) deleteBotDispatchData(ctx context.Context, hostID, botID string, now time.Time) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM bot_dispatches WHERE bot_host_id = ? AND bot_id = ?`, hostID, botID); err != nil {
		return err
	}
	return s.revokeBotCLITokensForBot(ctx, hostID, botID, now)
}

func (s *store) insertBotWorkerReceipt(ctx context.Context, rec BotWorkerReceipt) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT INTO bot_worker_receipts
(dispatch_id, request_id, target_host_id, target_session_id, payload, state, error, created_at, delivered_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(dispatch_id, request_id, target_session_id) DO NOTHING`,
		rec.DispatchID, rec.RequestID, rec.TargetHostID, rec.TargetSessionID, rec.Payload,
		rec.State, rec.Error, ms(rec.CreatedAt), msTimePtr(rec.DeliveredAt))
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *store) listPendingBotWorkerReceipts(ctx context.Context, limit int) ([]BotWorkerReceipt, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.db.QueryContext(ctx, `SELECT dispatch_id, request_id, target_host_id, target_session_id,
payload, state, error, created_at, delivered_at FROM bot_worker_receipts
WHERE state = 'pending' ORDER BY created_at, dispatch_id, request_id, target_session_id LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotWorkerReceipt
	for rows.Next() {
		var (
			rec         BotWorkerReceipt
			createdAt   int64
			deliveredAt sql.NullInt64
		)
		if err := rows.Scan(&rec.DispatchID, &rec.RequestID, &rec.TargetHostID, &rec.TargetSessionID,
			&rec.Payload, &rec.State, &rec.Error, &createdAt, &deliveredAt); err != nil {
			return nil, err
		}
		rec.CreatedAt = timeFromMS(createdAt)
		rec.DeliveredAt = msTime(deliveredAt)
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) markBotWorkerReceiptDelivered(ctx context.Context, dispatchID, requestID, targetSessionID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_worker_receipts SET state = 'delivered', error = '', delivered_at = ?
WHERE dispatch_id = ? AND request_id = ? AND target_session_id = ? AND state = 'pending'`,
		ms(now), dispatchID, requestID, targetSessionID)
	return err
}

func (s *store) markBotWorkerReceiptDropped(ctx context.Context, dispatchID, requestID, targetSessionID, reason string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_worker_receipts SET state = 'dropped', error = ?, delivered_at = ?
WHERE dispatch_id = ? AND request_id = ? AND target_session_id = ? AND state = 'pending'`,
		reason, ms(now), dispatchID, requestID, targetSessionID)
	return err
}

func (s *store) insertBotMail(ctx context.Context, rec BotMail) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_mail
(id, dispatch_id, bot_host_id, bot_id, chat_id, kind, body, state, error, created_at, delivered_at, wake_turn_id)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.DispatchID, rec.BotHostID, rec.BotID, rec.ChatID, rec.Kind, rec.Body,
		rec.State, rec.Error, ms(rec.CreatedAt), msTimePtr(rec.DeliveredAt), rec.WakeTurnID)
	return err
}

func (s *store) listPendingBotMail(ctx context.Context, limit int) ([]BotMail, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, dispatch_id, bot_host_id, bot_id, chat_id, kind, body,
state, error, created_at, delivered_at, wake_turn_id FROM bot_mail
WHERE state = 'pending' ORDER BY created_at, id LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotMail
	for rows.Next() {
		var (
			rec         BotMail
			createdAt   int64
			deliveredAt sql.NullInt64
		)
		if err := rows.Scan(&rec.ID, &rec.DispatchID, &rec.BotHostID, &rec.BotID, &rec.ChatID,
			&rec.Kind, &rec.Body, &rec.State, &rec.Error, &createdAt, &deliveredAt, &rec.WakeTurnID); err != nil {
			return nil, err
		}
		rec.CreatedAt = timeFromMS(createdAt)
		rec.DeliveredAt = msTime(deliveredAt)
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) markBotMailDelivered(ctx context.Context, id, wakeTurnID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_mail SET state = 'delivered', delivered_at = ?, wake_turn_id = ?, error = ''
WHERE id = ? AND state = 'pending'`, ms(now), wakeTurnID, id)
	return err
}

func (s *store) markBotMailDropped(ctx context.Context, id, message string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_mail SET state = 'dropped', error = ?, delivered_at = ?
WHERE id = ? AND state = 'pending'`, message, ms(now), id)
	return err
}

func (s *store) dropPendingBotMailForDispatch(ctx context.Context, dispatchID, reason string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_mail SET state = 'dropped', error = ?, delivered_at = ?
WHERE dispatch_id = ? AND state = 'pending'`, reason, ms(now), dispatchID)
	return err
}

func (s *store) dropPendingBotMailForDispatchKind(ctx context.Context, dispatchID, kind, reason string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_mail SET state = 'dropped', error = ?, delivered_at = ?
WHERE dispatch_id = ? AND kind = ? AND state = 'pending'`, reason, ms(now), dispatchID, kind)
	return err
}

func (s *store) failBotDispatchStarting(ctx context.Context, id, errText string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'failed', error = ?,
ended_at = ?, updated_at = ? WHERE id = ? AND status = 'starting'`, errText, ms(now), ms(now), id)
	return err
}

func (s *store) deleteBotDispatch(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM bot_dispatches WHERE id = ?`, id)
	return err
}

func (s *store) failStaleStartingBotDispatches(ctx context.Context, cutoff, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET status = 'failed',
error = 'worker start was interrupted', ended_at = ?, updated_at = ?
WHERE status = 'starting' AND created_at < ?`, ms(now), ms(now), ms(cutoff))
	return err
}

func (s *store) updateBotDispatchPrompt(ctx context.Context, id, prompt string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_dispatches SET prompt = ?, updated_at = ? WHERE id = ?`,
		prompt, ms(now), id)
	return err
}

func (s *store) deleteBotDispatchDataForHost(ctx context.Context, hostID string, now time.Time) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM bot_dispatches WHERE bot_host_id = ?`, hostID); err != nil {
		return err
	}
	return s.revokeBotCLITokensForHost(ctx, hostID, now)
}
