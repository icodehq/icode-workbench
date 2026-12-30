package hostdata

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// ChatStore reads and writes structured chat state.
type ChatStore struct {
	q dbtx
}

// InsertChatSession creates the chat-specific half of a session row.
func (s ChatStore) InsertChatSession(ctx context.Context, session ChatSession) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_sessions (session_id, provider_handle, permission_mode, model)
VALUES (?, ?, ?, ?)`,
		session.SessionID, nullString(session.ProviderHandle), chatPermissionOrDefault(session.PermissionMode), session.Model)
	return mapSQLError(err)
}

// GetChatSession returns a session's chat metadata.
func (s ChatStore) GetChatSession(ctx context.Context, sessionID string) (ChatSession, error) {
	var (
		session ChatSession
		handle  sql.NullString
		mode    string
	)
	err := s.q.QueryRowContext(ctx, `
SELECT session_id, provider_handle, permission_mode, model
FROM chat_sessions WHERE session_id = ?`, sessionID).Scan(
		&session.SessionID, &handle, &mode, &session.Model)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatSession{}, notFound("chat session", sessionID)
	}
	if err != nil {
		return ChatSession{}, mapSQLError(err)
	}
	session.ProviderHandle = handle.String
	session.PermissionMode = ChatPermissionMode(mode)
	return session, nil
}

// SetProviderHandle stores the provider conversation handle.
func (s ChatStore) SetProviderHandle(ctx context.Context, sessionID, handle string) error {
	return s.updateChatSession(ctx, sessionID, `
UPDATE chat_sessions SET provider_handle = ? WHERE session_id = ?`,
		nullString(handle), sessionID)
}

// SetPermissionMode stores a chat's requested permission mode.
func (s ChatStore) SetPermissionMode(ctx context.Context, sessionID string, mode ChatPermissionMode) error {
	return s.updateChatSession(ctx, sessionID, `
UPDATE chat_sessions SET permission_mode = ? WHERE session_id = ?`,
		chatPermissionOrDefault(mode), sessionID)
}

func (s ChatStore) updateChatSession(ctx context.Context, sessionID, query string, args ...any) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, query, args...))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("chat session", sessionID)
	}
	return nil
}

// CreateTurn inserts a turn row.
func (s ChatStore) CreateTurn(ctx context.Context, turn ChatTurn) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_turns (
  turn_id, session_id, incarnation_id, state, prompt, attachments_json, stop_reason,
  error_code, error_message, usage_json, origin, origin_ref, started_at, ended_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		turn.TurnID, turn.SessionID, turn.IncarnationID, turn.State, turn.Prompt,
		rawAttachmentsJSON(turn.AttachmentsJSON), nullString(turn.StopReason), nullString(turn.ErrorCode), nullString(turn.ErrorMessage),
		nullString(turn.UsageJSON), turn.Origin, turn.OriginRef, epochMillis(turn.StartedAt), nullTime(turn.EndedAt))
	return mapSQLError(err)
}

// SetTurnState updates a non-terminal turn state.
func (s ChatStore) SetTurnState(ctx context.Context, sessionID, incarnationID, turnID, state string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_turns SET state = ?
WHERE session_id = ? AND incarnation_id = ? AND turn_id = ? AND ended_at IS NULL`,
		state, sessionID, incarnationID, turnID))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("chat turn", turnID)
	}
	return nil
}

// SetTurnUsage stores the latest provider usage for a turn.
func (s ChatStore) SetTurnUsage(ctx context.Context, sessionID, incarnationID, turnID, usageJSON string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_turns SET usage_json = ?
WHERE session_id = ? AND incarnation_id = ? AND turn_id = ?`,
		nullString(usageJSON), sessionID, incarnationID, turnID))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("chat turn", turnID)
	}
	return nil
}

// FinishTurn records a turn's terminal state.
func (s ChatStore) FinishTurn(
	ctx context.Context,
	sessionID, incarnationID, turnID, state, stopReason, errorCode, errorMessage, usageJSON string,
	now time.Time,
) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_turns
SET state = ?, stop_reason = ?, error_code = ?, error_message = ?,
    usage_json = COALESCE(?, usage_json), ended_at = ?
WHERE session_id = ? AND incarnation_id = ? AND turn_id = ?`,
		state, nullString(stopReason), nullString(errorCode), nullString(errorMessage),
		nullString(usageJSON), epochMillis(now), sessionID, incarnationID, turnID))
	if err != nil {
		return err
	}
	if !ok {
		return notFound("chat turn", turnID)
	}
	return nil
}

// AppendItem inserts or updates a durable transcript item and returns its ordinal.
func (s ChatStore) AppendItem(ctx context.Context, item ChatItem) (int64, error) {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_items (
  session_id, incarnation_id, turn_id, bridge_seq, item_key, kind, payload, agent_id,
  created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(incarnation_id, item_key) DO UPDATE SET
  bridge_seq = excluded.bridge_seq,
  payload = excluded.payload,
  agent_id = excluded.agent_id,
  updated_at = excluded.updated_at`,
		item.SessionID, item.IncarnationID, item.TurnID, item.BridgeSeq, item.ItemKey,
		item.Kind, item.Payload, item.AgentID, epochMillis(item.CreatedAt), epochMillis(item.UpdatedAt))
	if err != nil {
		return 0, mapSQLError(err)
	}
	var ordinal int64
	err = s.q.QueryRowContext(ctx, `
SELECT ordinal FROM chat_items WHERE incarnation_id = ? AND item_key = ?`,
		item.IncarnationID, item.ItemKey).Scan(&ordinal)
	if err != nil {
		return 0, mapSQLError(err)
	}
	return ordinal, nil
}

// RecordRequest inserts a permission or question request.
func (s ChatStore) RecordRequest(ctx context.Context, request ChatRequest) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_requests (
  request_id, session_id, incarnation_id, turn_id, kind, payload, state,
  response, created_at, resolved_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(session_id, incarnation_id, request_id) DO UPDATE SET
  payload = excluded.payload,
  state = excluded.state,
  response = excluded.response,
  resolved_at = excluded.resolved_at`,
		request.RequestID, request.SessionID, request.IncarnationID, nullString(request.TurnID),
		request.Kind, request.Payload, request.State, nullString(request.Response),
		epochMillis(request.CreatedAt), nullTime(request.ResolvedAt))
	return mapSQLError(err)
}

// ResolveRequest records a request outcome. It returns false if the request was
// already resolved.
func (s ChatStore) ResolveRequest(
	ctx context.Context,
	sessionID, incarnationID, requestID, state, response string,
	now time.Time,
) (bool, error) {
	return rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_requests
SET state = ?, response = ?, resolved_at = ?
WHERE session_id = ? AND incarnation_id = ? AND request_id = ? AND state = 'pending'`,
		state, nullString(response), epochMillis(now), sessionID, incarnationID, requestID))
}

// GetChatRequest returns one request row.
func (s ChatStore) GetChatRequest(ctx context.Context, sessionID, incarnationID, requestID string) (ChatRequest, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT request_id, session_id, incarnation_id, turn_id, kind, payload, state,
       response, created_at, resolved_at
FROM chat_requests WHERE session_id = ? AND incarnation_id = ? AND request_id = ?`,
		sessionID, incarnationID, requestID)
	request, err := scanChatRequest(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatRequest{}, notFound("chat request", requestID)
	}
	if err != nil {
		return ChatRequest{}, mapSQLError(err)
	}
	return request, nil
}

// PendingRequests returns a session incarnation's unresolved requests.
func (s ChatStore) PendingRequests(ctx context.Context, sessionID, incarnationID string) ([]ChatRequest, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT request_id, session_id, incarnation_id, turn_id, kind, payload, state,
       response, created_at, resolved_at
FROM chat_requests
WHERE session_id = ? AND incarnation_id = ? AND state = 'pending'
ORDER BY created_at, request_id`, sessionID, incarnationID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ChatRequest
	for rows.Next() {
		request, err := scanChatRequest(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, request)
	}
	return out, mapSQLError(rows.Err())
}

// ExpirePendingRequests marks every pending request expired. It is used when
// the host restarts and no live bridge request can still answer.
func (s ChatStore) ExpirePendingRequests(ctx context.Context, now time.Time) (int64, error) {
	result, err := s.q.ExecContext(ctx, `
UPDATE chat_requests SET state = 'expired', resolved_at = ?
WHERE state = 'pending'`, epochMillis(now))
	if err != nil {
		return 0, mapSQLError(err)
	}
	return result.RowsAffected()
}

// ExpireSessionRequests marks one session incarnation's pending requests
// expired when that chat runtime ends.
func (s ChatStore) ExpireSessionRequests(ctx context.Context, sessionID, incarnationID string, now time.Time) (int64, error) {
	result, err := s.q.ExecContext(ctx, `
UPDATE chat_requests SET state = 'expired', resolved_at = ?
WHERE session_id = ? AND incarnation_id = ? AND state = 'pending'`,
		epochMillis(now), sessionID, incarnationID)
	if err != nil {
		return 0, mapSQLError(err)
	}
	return result.RowsAffected()
}

// FailOpenTurns fails turns left non-terminal by a host restart.
func (s ChatStore) FailOpenTurns(ctx context.Context, reason string, now time.Time) (int64, error) {
	result, err := s.q.ExecContext(ctx, `
UPDATE chat_turns
SET state = 'failed', error_code = 'host_restarted', error_message = ?, ended_at = ?
WHERE state IN ('pending','streaming','waiting_input')`, reason, epochMillis(now))
	if err != nil {
		return 0, mapSQLError(err)
	}
	return result.RowsAffected()
}

// Items returns transcript items ordered ascending. before is exclusive; zero
// starts from the newest item. hasMore reports an older page.
func (s ChatStore) Items(ctx context.Context, sessionID string, before int64, limit int) ([]ChatItem, bool, error) {
	return s.scopedItems(ctx, sessionID, "", before, limit)
}

// SubagentItems returns one subagent's transcript in ordinal order. Main
// history pages exclude these rows so child output cannot crowd them.
func (s ChatStore) SubagentItems(ctx context.Context, sessionID, agentID string, before int64, limit int) ([]ChatItem, bool, error) {
	return s.scopedItems(ctx, sessionID, agentID, before, limit)
}

func (s ChatStore) scopedItems(ctx context.Context, sessionID, agentID string, before int64, limit int) ([]ChatItem, bool, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	query := `
SELECT ordinal, session_id, incarnation_id, turn_id, bridge_seq, item_key, kind,
       payload, agent_id, created_at, updated_at
FROM chat_items WHERE session_id = ? AND agent_id = ?`
	args := []any{sessionID, agentID}
	if before > 0 {
		query += ` AND ordinal < ?`
		args = append(args, before)
	}
	query += ` ORDER BY ordinal DESC LIMIT ?`
	args = append(args, limit+1)
	rows, err := s.q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, false, mapSQLError(err)
	}
	defer rows.Close()
	out := make([]ChatItem, 0, limit)
	for rows.Next() {
		item, err := scanChatItem(rows)
		if err != nil {
			return nil, false, mapSQLError(err)
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, false, mapSQLError(err)
	}
	hasMore := len(out) > limit
	if hasMore {
		out = out[:limit]
	}
	for left, right := 0, len(out)-1; left < right; left, right = left+1, right-1 {
		out[left], out[right] = out[right], out[left]
	}
	return out, hasMore, nil
}

// EnsureTurn inserts a turn if it does not exist. It returns true when the
// row was created. Automatic provider turns use an empty prompt.
func (s ChatStore) EnsureTurn(ctx context.Context, turn ChatTurn) (bool, error) {
	result, err := s.q.ExecContext(ctx, `
INSERT OR IGNORE INTO chat_turns (
  turn_id, session_id, incarnation_id, state, prompt, attachments_json, stop_reason,
  error_code, error_message, usage_json, origin, origin_ref, started_at, ended_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		turn.TurnID, turn.SessionID, turn.IncarnationID, turn.State, turn.Prompt,
		rawAttachmentsJSON(turn.AttachmentsJSON), nullString(turn.StopReason),
		nullString(turn.ErrorCode), nullString(turn.ErrorMessage), nullString(turn.UsageJSON),
		turn.Origin, turn.OriginRef, epochMillis(turn.StartedAt), nullTime(turn.EndedAt))
	if err != nil {
		return false, mapSQLError(err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return false, mapSQLError(err)
	}
	return affected > 0, nil
}

// SettleIncarnationWork marks live task/subagent rows from a finished chat
// incarnation terminal, returning the updated rows so callers can publish
// them to open clients.
func (s ChatStore) SettleIncarnationWork(
	ctx context.Context,
	sessionID, incarnationID, taskState, subagentState string,
	now time.Time,
) ([]ChatItem, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT ordinal, session_id, incarnation_id, turn_id, bridge_seq, item_key, kind,
       payload, agent_id, created_at, updated_at
FROM chat_items
WHERE session_id = ? AND incarnation_id = ? AND kind IN ('background_task.updated', 'subagent.updated')`,
		sessionID, incarnationID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	items, err := scanChatItems(rows)
	if err != nil {
		return nil, mapSQLError(err)
	}
	return s.settleWorkItems(ctx, items, taskState, subagentState, now)
}

// SettleOpenWork settles active task/subagent rows left behind by an earlier
// host process. A resumed or recovered chat must not show stale work as live.
func (s ChatStore) SettleOpenWork(
	ctx context.Context,
	taskState, subagentState string,
	now time.Time,
) ([]ChatItem, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT ordinal, session_id, incarnation_id, turn_id, bridge_seq, item_key, kind,
       payload, agent_id, created_at, updated_at
FROM chat_items
WHERE kind IN ('background_task.updated', 'subagent.updated')`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	items, err := scanChatItems(rows)
	if err != nil {
		return nil, mapSQLError(err)
	}
	return s.settleWorkItems(ctx, items, taskState, subagentState, now)
}

func scanChatItems(rows *sql.Rows) ([]ChatItem, error) {
	defer rows.Close()
	var items []ChatItem
	for rows.Next() {
		item, err := scanChatItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

func (s ChatStore) settleWorkItems(
	ctx context.Context,
	items []ChatItem,
	taskState, subagentState string,
	now time.Time,
) ([]ChatItem, error) {
	var updated []ChatItem
	for _, item := range items {
		var payload map[string]any
		if json.Unmarshal([]byte(item.Payload), &payload) != nil {
			continue
		}
		state, _ := payload["state"].(string)
		if !chatWorkStateActive(state) {
			continue
		}
		if item.Kind == "subagent.updated" {
			payload["state"] = subagentState
		} else {
			payload["state"] = taskState
			payload["backgrounded"] = false
		}
		payload["settledAt"] = now.UnixMilli()
		data, err := json.Marshal(payload)
		if err != nil {
			continue
		}
		if _, err := s.q.ExecContext(ctx, `
UPDATE chat_items SET payload = ?, updated_at = ? WHERE ordinal = ?`,
			string(data), epochMillis(now), item.Ordinal); err != nil {
			return nil, mapSQLError(err)
		}
		item.Payload = string(data)
		item.UpdatedAt = now
		updated = append(updated, item)
	}
	return updated, nil
}

func chatWorkStateActive(state string) bool {
	switch state {
	case "working", "monitoring", "waiting":
		return true
	default:
		return false
	}
}

// Turns returns a session's turns ordered oldest first.
func (s ChatStore) Turns(ctx context.Context, sessionID string) ([]ChatTurn, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT turn_id, session_id, incarnation_id, state, prompt, attachments_json, stop_reason,
       error_code, error_message, usage_json, origin, origin_ref, started_at, ended_at
FROM chat_turns WHERE session_id = ? ORDER BY started_at, turn_id`, sessionID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ChatTurn
	for rows.Next() {
		turn, err := scanChatTurn(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, turn)
	}
	return out, mapSQLError(rows.Err())
}

// Requests returns all requests for a session ordered oldest first.
func (s ChatStore) Requests(ctx context.Context, sessionID string) ([]ChatRequest, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT request_id, session_id, incarnation_id, turn_id, kind, payload, state,
       response, created_at, resolved_at
FROM chat_requests WHERE session_id = ? ORDER BY created_at, request_id`, sessionID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ChatRequest
	for rows.Next() {
		request, err := scanChatRequest(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, request)
	}
	return out, mapSQLError(rows.Err())
}

// DeleteJournal removes a chat's transcript and requests, preserving the
// session row. Restart uses this for a fresh conversation.
func (s ChatStore) DeleteJournal(ctx context.Context, sessionID string) error {
	for _, query := range []string{
		`DELETE FROM chat_requests WHERE session_id = ?`,
		`DELETE FROM chat_items WHERE session_id = ?`,
		`DELETE FROM chat_turns WHERE session_id = ?`,
	} {
		if _, err := s.q.ExecContext(ctx, query, sessionID); err != nil {
			return mapSQLError(err)
		}
	}
	return nil
}

func chatPermissionOrDefault(value ChatPermissionMode) string {
	if value == "" {
		return string(ChatPermissionFullAccess)
	}
	return string(value)
}

func scanChatTurn(row rowScanner) (ChatTurn, error) {
	var (
		turn                            ChatTurn
		stopReason, errorCode, errorMsg sql.NullString
		usage                           sql.NullString
		startedAt                       int64
		endedAt                         sql.NullInt64
	)
	if err := row.Scan(&turn.TurnID, &turn.SessionID, &turn.IncarnationID, &turn.State,
		&turn.Prompt, &turn.AttachmentsJSON, &stopReason, &errorCode, &errorMsg, &usage,
		&turn.Origin, &turn.OriginRef, &startedAt, &endedAt); err != nil {
		return ChatTurn{}, err
	}
	turn.StopReason = stopReason.String
	turn.ErrorCode = errorCode.String
	turn.ErrorMessage = errorMsg.String
	turn.UsageJSON = usage.String
	turn.StartedAt = timeFromMillis(startedAt)
	if endedAt.Valid {
		value := timeFromMillis(endedAt.Int64)
		turn.EndedAt = &value
	}
	return turn, nil
}

func scanChatItem(row rowScanner) (ChatItem, error) {
	var (
		item                 ChatItem
		createdAt, updatedAt int64
	)
	if err := row.Scan(&item.Ordinal, &item.SessionID, &item.IncarnationID, &item.TurnID,
		&item.BridgeSeq, &item.ItemKey, &item.Kind, &item.Payload, &item.AgentID,
		&createdAt, &updatedAt); err != nil {
		return ChatItem{}, err
	}
	item.CreatedAt = timeFromMillis(createdAt)
	item.UpdatedAt = timeFromMillis(updatedAt)
	return item, nil
}

func scanChatRequest(row rowScanner) (ChatRequest, error) {
	var (
		request          ChatRequest
		turnID, response sql.NullString
		createdAt        int64
		resolvedAt       sql.NullInt64
	)
	if err := row.Scan(&request.RequestID, &request.SessionID, &request.IncarnationID,
		&turnID, &request.Kind, &request.Payload, &request.State, &response,
		&createdAt, &resolvedAt); err != nil {
		return ChatRequest{}, err
	}
	request.TurnID = turnID.String
	request.Response = response.String
	request.CreatedAt = timeFromMillis(createdAt)
	if resolvedAt.Valid {
		value := timeFromMillis(resolvedAt.Int64)
		request.ResolvedAt = &value
	}
	return request, nil
}

// EnqueueQueuedPrompt appends a prompt to a session's host-owned queue.
func (s ChatStore) EnqueueQueuedPrompt(ctx context.Context, item ChatQueueItem) (ChatQueueItem, error) {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_queue (queue_id, session_id, position, text, attachments_json, state, author, created_at, updated_at)
VALUES (?, ?, (
  SELECT COALESCE(MAX(position), 0) + 1 FROM chat_queue
  WHERE session_id = ? AND state = 'queued'
), ?, ?, 'queued', ?, ?, ?)`,
		item.QueueID, item.SessionID, item.SessionID, item.Text, attachmentsJSON(item.Attachments), item.Author,
		epochMillis(item.CreatedAt), epochMillis(item.UpdatedAt))
	if err != nil {
		return ChatQueueItem{}, mapSQLError(err)
	}
	var position int64
	if err := s.q.QueryRowContext(ctx, `SELECT position FROM chat_queue WHERE queue_id = ?`, item.QueueID).Scan(&position); err != nil {
		return ChatQueueItem{}, mapSQLError(err)
	}
	item.Position = position
	item.State = "queued"
	return item, nil
}

// QueuedPrompts returns a session's waiting queue in order.
func (s ChatStore) QueuedPrompts(ctx context.Context, sessionID string) ([]ChatQueueItem, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT queue_id, session_id, position, text, attachments_json, state, author, created_at, updated_at
FROM chat_queue WHERE session_id = ? AND state = 'queued'
ORDER BY position, queue_id`, sessionID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ChatQueueItem
	for rows.Next() {
		item, err := scanChatQueueItem(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, item)
	}
	return out, mapSQLError(rows.Err())
}

// NextQueuedPrompt returns the first waiting prompt.
func (s ChatStore) NextQueuedPrompt(ctx context.Context, sessionID string) (ChatQueueItem, bool, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT queue_id, session_id, position, text, attachments_json, state, author, created_at, updated_at
FROM chat_queue WHERE session_id = ? AND state = 'queued'
ORDER BY position, queue_id LIMIT 1`, sessionID)
	item, err := scanChatQueueItem(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatQueueItem{}, false, nil
	}
	if err != nil {
		return ChatQueueItem{}, false, mapSQLError(err)
	}
	return item, true, nil
}

// UpdateQueuedPrompt edits a waiting prompt.
func (s ChatStore) UpdateQueuedPrompt(ctx context.Context, sessionID, queueID, text string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_queue SET text = ?, updated_at = ?
WHERE session_id = ? AND queue_id = ? AND state = 'queued'`,
		text, epochMillis(now), sessionID, queueID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("chat queue item", queueID)
	}
	return nil
}

// DeleteQueuedPrompt removes one waiting prompt.
func (s ChatStore) DeleteQueuedPrompt(ctx context.Context, sessionID, queueID string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
DELETE FROM chat_queue WHERE session_id = ? AND queue_id = ? AND state = 'queued'`,
		sessionID, queueID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("chat queue item", queueID)
	}
	return nil
}

// GetQueuedPrompt reads one waiting prompt.
func (s ChatStore) GetQueuedPrompt(ctx context.Context, sessionID, queueID string) (ChatQueueItem, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT queue_id, session_id, position, text, attachments_json, state, author, created_at, updated_at
FROM chat_queue WHERE session_id = ? AND queue_id = ? AND state = 'queued'`,
		sessionID, queueID)
	item, err := scanChatQueueItem(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatQueueItem{}, notFound("chat queue item", queueID)
	}
	if err != nil {
		return ChatQueueItem{}, mapSQLError(err)
	}
	return item, nil
}

// MarkQueuedPromptSubmitted moves a waiting prompt out of the queue.
func (s ChatStore) MarkQueuedPromptSubmitted(ctx context.Context, sessionID, queueID string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_queue SET state = 'submitted', updated_at = ?
WHERE session_id = ? AND queue_id = ? AND state = 'queued'`,
		epochMillis(now), sessionID, queueID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("chat queue item", queueID)
	}
	return nil
}

// RestoreSubmittedPrompt returns a dispatched prompt to the waiting queue when
// its turn failed to start.
func (s ChatStore) RestoreSubmittedPrompt(ctx context.Context, sessionID, queueID string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_queue SET state = 'queued', updated_at = ?
WHERE session_id = ? AND queue_id = ? AND state = 'submitted'`,
		epochMillis(now), sessionID, queueID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("chat queue item", queueID)
	}
	return nil
}

// HasQueuedPrompts reports whether the session has waiting prompts.
func (s ChatStore) HasQueuedPrompts(ctx context.Context, sessionID string) (bool, error) {
	var exists int
	if err := s.q.QueryRowContext(ctx, `
SELECT EXISTS(SELECT 1 FROM chat_queue WHERE session_id = ? AND state = 'queued')`,
		sessionID).Scan(&exists); err != nil {
		return false, mapSQLError(err)
	}
	return exists == 1, nil
}

// QueuePause reports why the waiting queue is holding, if it is.
func (s ChatStore) QueuePause(ctx context.Context, sessionID string) (string, time.Time, bool, error) {
	var reason string
	var pausedAt int64
	err := s.q.QueryRowContext(ctx, `
SELECT pause_reason, paused_at FROM chat_queue_state WHERE session_id = ?`,
		sessionID).Scan(&reason, &pausedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return "", time.Time{}, false, nil
	}
	if err != nil {
		return "", time.Time{}, false, mapSQLError(err)
	}
	return reason, timeFromMillis(pausedAt), true, nil
}

// SetQueuePause records why the queue is holding its waiting prompts.
func (s ChatStore) SetQueuePause(ctx context.Context, sessionID, reason string, now time.Time) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_queue_state (session_id, pause_reason, paused_at, updated_at)
VALUES (?, ?, ?, ?)
ON CONFLICT(session_id) DO UPDATE SET
  pause_reason = excluded.pause_reason,
  paused_at = excluded.paused_at,
  updated_at = excluded.updated_at`,
		sessionID, reason, epochMillis(now), epochMillis(now))
	return mapSQLError(err)
}

// ClearQueuePause lifts the pause so waiting prompts can dispatch again.
func (s ChatStore) ClearQueuePause(ctx context.Context, sessionID string) error {
	_, err := s.q.ExecContext(ctx, `DELETE FROM chat_queue_state WHERE session_id = ?`, sessionID)
	return mapSQLError(err)
}

func scanChatQueueItem(row interface{ Scan(...any) error }) (ChatQueueItem, error) {
	var (
		item        ChatQueueItem
		attachments string
		createdAt   int64
		updatedAt   int64
	)
	if err := row.Scan(&item.QueueID, &item.SessionID, &item.Position, &item.Text,
		&attachments, &item.State, &item.Author, &createdAt, &updatedAt); err != nil {
		return ChatQueueItem{}, err
	}
	item.Attachments = attachmentsFromJSON(attachments)
	item.CreatedAt = timeFromMillis(createdAt)
	item.UpdatedAt = timeFromMillis(updatedAt)
	return item, nil
}

// ActiveTurn returns the session's non-terminal turn, if any.
func (s ChatStore) ActiveTurn(ctx context.Context, sessionID string) (ChatTurn, bool, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT turn_id, session_id, incarnation_id, state, prompt, attachments_json, stop_reason,
       error_code, error_message, usage_json, origin, origin_ref, started_at, ended_at
FROM chat_turns
WHERE session_id = ? AND state IN ('pending','streaming','waiting_input')
ORDER BY started_at DESC, turn_id DESC LIMIT 1`, sessionID)
	turn, err := scanChatTurn(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatTurn{}, false, nil
	}
	if err != nil {
		return ChatTurn{}, false, mapSQLError(err)
	}
	return turn, true, nil
}

// OpenSessionTurns lists the non-terminal turns of one session incarnation.
func (s ChatStore) OpenSessionTurns(ctx context.Context, sessionID, incarnationID string) ([]string, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT turn_id FROM chat_turns
WHERE session_id = ? AND incarnation_id = ? AND state IN ('pending','streaming','waiting_input')
ORDER BY started_at, turn_id`, sessionID, incarnationID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, mapSQLError(err)
		}
		ids = append(ids, id)
	}
	return ids, mapSQLError(rows.Err())
}

// FailOpenSessionTurns fails turns a session ended before they completed.
func (s ChatStore) FailOpenSessionTurns(ctx context.Context, sessionID, incarnationID, reason string, now time.Time) error {
	_, err := s.q.ExecContext(ctx, `
UPDATE chat_turns SET state = 'failed', error_code = 'session_ended', error_message = ?, ended_at = ?
WHERE session_id = ? AND incarnation_id = ? AND state IN ('pending','streaming','waiting_input')`,
		reason, epochMillis(now), sessionID, incarnationID)
	return mapSQLError(err)
}

// InsertAttachment records one staged chat attachment.
func (s ChatStore) InsertAttachment(ctx context.Context, attachment ChatAttachment) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO chat_attachments (attachment_id, session_id, name, mime, size, path, state, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		attachment.AttachmentID, attachment.SessionID, attachment.Name, attachment.Mime,
		attachment.Size, attachment.Path, attachment.State, epochMillis(attachment.CreatedAt))
	return mapSQLError(err)
}

// StagedAttachments lists uploads waiting for a prompt.
func (s ChatStore) StagedAttachments(ctx context.Context, sessionID string) ([]ChatAttachment, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT attachment_id, session_id, name, mime, size, path, state, created_at
FROM chat_attachments WHERE session_id = ? AND state = 'staged'
ORDER BY created_at, attachment_id`, sessionID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ChatAttachment
	for rows.Next() {
		attachment, err := scanChatAttachment(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, attachment)
	}
	return out, mapSQLError(rows.Err())
}

// AllAttachments lists every attachment row. Storage migration uses it to
// rewrite paths after the data directory moves.
func (s ChatStore) AllAttachments(ctx context.Context) ([]ChatAttachment, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT attachment_id, session_id, name, mime, size, path, state, created_at
FROM chat_attachments ORDER BY created_at, attachment_id`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ChatAttachment
	for rows.Next() {
		attachment, err := scanChatAttachment(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, attachment)
	}
	return out, mapSQLError(rows.Err())
}

// UpdateAttachmentPath rewrites one attachment's stored path.
func (s ChatStore) UpdateAttachmentPath(ctx context.Context, sessionID, attachmentID, path string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_attachments SET path = ? WHERE session_id = ? AND attachment_id = ?`,
		path, sessionID, attachmentID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("chat attachment", attachmentID)
	}
	return nil
}

// GetAttachment reads one staged or sent attachment.
func (s ChatStore) GetAttachment(ctx context.Context, sessionID, attachmentID string) (ChatAttachment, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT attachment_id, session_id, name, mime, size, path, state, created_at
FROM chat_attachments WHERE session_id = ? AND attachment_id = ?`, sessionID, attachmentID)
	attachment, err := scanChatAttachment(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatAttachment{}, notFound("chat attachment", attachmentID)
	}
	if err != nil {
		return ChatAttachment{}, mapSQLError(err)
	}
	return attachment, nil
}

// MarkAttachmentsQueued reserves staged uploads for a queued prompt.
func (s ChatStore) MarkAttachmentsQueued(ctx context.Context, sessionID string, attachmentIDs []string) error {
	for _, attachmentID := range attachmentIDs {
		if _, err := s.q.ExecContext(ctx, `
UPDATE chat_attachments SET state = 'queued'
WHERE session_id = ? AND attachment_id = ? AND state = 'staged'`, sessionID, attachmentID); err != nil {
			return mapSQLError(err)
		}
	}
	return nil
}

// MarkAttachmentsStaged releases reserved uploads back to the composer.
func (s ChatStore) MarkAttachmentsStaged(ctx context.Context, sessionID string, attachmentIDs []string) error {
	for _, attachmentID := range attachmentIDs {
		if _, err := s.q.ExecContext(ctx, `
UPDATE chat_attachments SET state = 'staged'
WHERE session_id = ? AND attachment_id = ? AND state = 'queued'`, sessionID, attachmentID); err != nil {
			return mapSQLError(err)
		}
	}
	return nil
}

// MarkAttachmentsSent moves staged or queued uploads into the sent state.
func (s ChatStore) MarkAttachmentsSent(ctx context.Context, sessionID string, attachmentIDs []string) error {
	for _, attachmentID := range attachmentIDs {
		if _, err := s.q.ExecContext(ctx, `
UPDATE chat_attachments SET state = 'sent'
WHERE session_id = ? AND attachment_id = ? AND state IN ('staged', 'queued')`, sessionID, attachmentID); err != nil {
			return mapSQLError(err)
		}
	}
	return nil
}

// DeleteAttachment removes one attachment row.
func (s ChatStore) DeleteAttachment(ctx context.Context, sessionID, attachmentID string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
DELETE FROM chat_attachments WHERE session_id = ? AND attachment_id = ?`, sessionID, attachmentID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("chat attachment", attachmentID)
	}
	return nil
}

func scanChatAttachment(row rowScanner) (ChatAttachment, error) {
	var (
		attachment ChatAttachment
		createdAt  int64
	)
	if err := row.Scan(&attachment.AttachmentID, &attachment.SessionID, &attachment.Name,
		&attachment.Mime, &attachment.Size, &attachment.Path, &attachment.State, &createdAt); err != nil {
		return ChatAttachment{}, err
	}
	attachment.CreatedAt = timeFromMillis(createdAt)
	return attachment, nil
}

func attachmentsJSON(values []string) string {
	if len(values) == 0 {
		return "[]"
	}
	data, err := json.Marshal(values)
	if err != nil {
		return "[]"
	}
	return string(data)
}

func rawAttachmentsJSON(value string) string {
	if value == "" {
		return "[]"
	}
	return value
}

func attachmentsFromJSON(value string) []string {
	if value == "" {
		return nil
	}
	var out []string
	if json.Unmarshal([]byte(value), &out) != nil {
		return nil
	}
	return out
}
