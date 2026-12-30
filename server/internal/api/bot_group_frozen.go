package api

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const maxGroupFrozenBytes = 512 << 10

func groupTurnDurationMs(turn BotGroupTurn, now time.Time) int64 {
	if turn.StartedAt == nil {
		return 0
	}
	ended := now
	if turn.EndedAt != nil {
		ended = *turn.EndedAt
	}
	delta := ended.Sub(*turn.StartedAt).Milliseconds()
	if delta < 0 {
		return 0
	}
	return delta
}

func frozenFromHistory(turn BotGroupTurn, history *protocol.SessionChatHistoryResult) string {
	if history == nil || strings.TrimSpace(turn.HostTurnID) == "" {
		return ""
	}
	var turnSnap *protocol.ChatTurnSnapshot
	for index := range history.Turns {
		if history.Turns[index].TurnID == turn.HostTurnID {
			copyTurn := history.Turns[index]
			turnSnap = &copyTurn
			break
		}
	}
	items := make([]protocol.ChatItemSnapshot, 0)
	for _, item := range history.Items {
		if item.TurnID == turn.HostTurnID {
			items = append(items, item)
		}
	}
	if turnSnap == nil && len(items) == 0 {
		return ""
	}
	return encodeGroupFrozenTurn(BotGroupFrozenTurnSnapshot{Turn: turnSnap, Items: items})
}

func encodeGroupFrozenTurn(frozen BotGroupFrozenTurnSnapshot) string {
	data, err := json.Marshal(frozen)
	if err != nil {
		return ""
	}
	if len(data) <= maxGroupFrozenBytes {
		return string(data)
	}
	// Keep the snapshot bounded by dropping the earliest journal rows and
	// marking the result partial so the UI never pretends it is complete.
	items := frozen.Items
	for len(items) > 0 {
		items = items[1:]
		partial := BotGroupFrozenTurnSnapshot{Turn: frozen.Turn, Items: items, Truncated: true}
		raw, marshalErr := json.Marshal(partial)
		if marshalErr != nil {
			break
		}
		if len(raw) <= maxGroupFrozenBytes {
			return string(raw)
		}
	}
	partial := BotGroupFrozenTurnSnapshot{Turn: frozen.Turn, Truncated: true}
	raw, marshalErr := json.Marshal(partial)
	if marshalErr != nil {
		return ""
	}
	if len(raw) > maxGroupFrozenBytes {
		return ""
	}
	return string(raw)
}

// fetchGroupTurnFrozen reads the seat transcript and freezes one turn's journal
// when a caller could not reuse an already fetched history page.
func (g *botGroupService) fetchGroupTurnFrozen(
	ctx context.Context,
	hostID, sessionID string,
	turn BotGroupTurn,
) string {
	if strings.TrimSpace(hostID) == "" || strings.TrimSpace(sessionID) == "" ||
		strings.TrimSpace(turn.HostTurnID) == "" || !g.s.hosts.IsOnline(hostID) {
		return ""
	}
	var history protocol.SessionChatHistoryResult
	if err := g.callHost(ctx, hostID, protocol.MethodSessionChatHistory,
		protocol.SessionChatHistoryParams{SessionID: sessionID, Limit: 500}, &history, 15*time.Second); err != nil {
		return ""
	}
	frozen := frozenFromHistory(turn, &history)
	if frozen != "" {
		return frozen
	}
	// The turn may sit just before the latest page; walk a few pages back.
	items := history.Items
	hasMore := history.HasMore
	for page := 0; page < 4 && hasMore && len(items) > 0; page++ {
		var older protocol.SessionChatHistoryResult
		if err := g.callHost(ctx, hostID, protocol.MethodSessionChatHistory,
			protocol.SessionChatHistoryParams{
				SessionID: sessionID, BeforeOrdinal: items[0].Ordinal, Limit: 500,
			}, &older, 15*time.Second); err != nil {
			break
		}
		for index := range older.Turns {
			if older.Turns[index].TurnID == turn.HostTurnID {
				history.Turns = older.Turns[index : index+1]
				history.Items = older.Items
				return frozenFromHistory(turn, &history)
			}
		}
		items = older.Items
		hasMore = older.HasMore
	}
	return ""
}
