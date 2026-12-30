package hostdata

import (
	"context"
	"time"
)

// ActiveSessionKeys returns all starting/live sessions as sessionID ->
// incarnationID. Host adoption uses it to partition recovery per session.
func (s SessionStore) ActiveSessionKeys(ctx context.Context) (map[string]string, error) {
	rows, err := s.q.QueryContext(ctx, `SELECT id, COALESCE(incarnation_id,'') FROM sessions WHERE state IN ('starting','live')`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var id, inc string
		if err := rows.Scan(&id, &inc); err != nil {
			return nil, mapSQLError(err)
		}
		out[id] = inc
	}
	return out, mapSQLError(rows.Err())
}

// RecoverActiveExcept marks active rows unavailable unless the session is in
// the adopted keep set with a matching incarnation.
func (s SessionStore) RecoverActiveExcept(ctx context.Context, keep map[string]string, now time.Time) (int64, error) {
	active, err := s.ActiveSessionKeys(ctx)
	if err != nil {
		return 0, err
	}
	var changed int64
	for id, inc := range active {
		if kept, ok := keep[id]; ok && kept != "" && kept == inc {
			continue
		}
		ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE sessions SET state = 'unavailable', incarnation_id = NULL, updated_at = ?,
    error_code = 'host_restarted', error_message = 'host restarted before the session terminated'
WHERE id = ? AND state IN ('starting','live')`,
			epochMillis(now), id))
		if err != nil {
			return changed, mapSQLError(err)
		}
		if ok {
			changed++
		}
	}
	return changed, nil
}

// ExpirePendingRequestsExcept expires pending requests not belonging to an
// adopted live session incarnation.
func (s ChatStore) ExpirePendingRequestsExcept(ctx context.Context, keep map[string]string, now time.Time) (int64, error) {
	rows, err := s.q.QueryContext(ctx, `SELECT session_id, incarnation_id, request_id FROM chat_requests WHERE state = 'pending'`)
	if err != nil {
		return 0, mapSQLError(err)
	}
	type key struct{ session, incarnation, request string }
	var pending []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.session, &k.incarnation, &k.request); err != nil {
			rows.Close()
			return 0, mapSQLError(err)
		}
		pending = append(pending, k)
	}
	rows.Close()
	var changed int64
	for _, k := range pending {
		if kept, ok := keep[k.session]; ok && kept != "" && kept == k.incarnation {
			continue
		}
		ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_requests SET state = 'expired', resolved_at = ?
WHERE session_id = ? AND incarnation_id = ? AND request_id = ? AND state = 'pending'`,
			epochMillis(now), k.session, k.incarnation, k.request))
		if err != nil {
			return changed, mapSQLError(err)
		}
		if ok {
			changed++
		}
	}
	return changed, nil
}

// FailOpenTurnsExcept fails open turns unless they belong to adopted live
// sessions with the matching incarnation.
func (s ChatStore) FailOpenTurnsExcept(ctx context.Context, keep map[string]string, reason string, now time.Time) (int64, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT session_id, incarnation_id, turn_id FROM chat_turns
WHERE state IN ('pending','streaming','waiting_input')`)
	if err != nil {
		return 0, mapSQLError(err)
	}
	type key struct{ session, incarnation, turn string }
	var open []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.session, &k.incarnation, &k.turn); err != nil {
			rows.Close()
			return 0, mapSQLError(err)
		}
		open = append(open, k)
	}
	rows.Close()
	var changed int64
	for _, k := range open {
		if kept, ok := keep[k.session]; ok && kept != "" && kept == k.incarnation {
			continue
		}
		ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE chat_turns SET state = 'failed', error_code = 'host_restarted', error_message = ?, ended_at = ?
WHERE turn_id = ? AND state IN ('pending','streaming','waiting_input')`,
			reason, epochMillis(now), k.turn))
		if err != nil {
			return changed, mapSQLError(err)
		}
		if ok {
			changed++
		}
	}
	return changed, nil
}

// SettleOpenWorkExcept settles live task/subagent rows whose incarnation is
// not part of the adopted live set.
func (s ChatStore) SettleOpenWorkExcept(ctx context.Context, keepIncarnations map[string]bool, taskState, subagentState string, now time.Time) ([]ChatItem, error) {
	return s.SettleOpenWorkFiltered(ctx, keepIncarnations, taskState, subagentState, now)
}

// SettleOpenWorkFiltered is the non-mutating-safe version of SettleOpenWork:
// it only settles rows whose incarnation is not in keepIncarnations.
func (s ChatStore) SettleOpenWorkFiltered(ctx context.Context, keepIncarnations map[string]bool, taskState, subagentState string, now time.Time) ([]ChatItem, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT ordinal, session_id, incarnation_id, turn_id, bridge_seq, item_key, kind,
       payload, agent_id, created_at, updated_at
FROM chat_items
WHERE kind IN ('background_task.updated', 'subagent.updated')`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	all, err := scanChatItems(rows)
	if err != nil {
		return nil, err
	}
	filtered := make([]ChatItem, 0, len(all))
	for _, item := range all {
		if keepIncarnations[item.IncarnationID] {
			continue
		}
		filtered = append(filtered, item)
	}
	return s.settleWorkItems(ctx, filtered, taskState, subagentState, now)
}
