package hostdata

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func seedChatSession(t *testing.T, store *Store, id string) {
	t.Helper()
	_, primary := seedRepoAndPrimary(t, store)
	session := testSession(id, primary.ID, SessionStateLive)
	session.Kind = SessionKindChat
	ctx := context.Background()
	if err := store.WithTx(ctx, func(tx *Tx) error {
		if err := tx.Sessions().Insert(ctx, session); err != nil {
			return err
		}
		return tx.Chat().InsertChatSession(ctx, ChatSession{
			SessionID:      id,
			ProviderHandle: "provider-handle",
			PermissionMode: ChatPermissionFullAccess,
		})
	}); err != nil {
		t.Fatalf("seed chat session: %v", err)
	}
}

func TestChatSessionRoundTrip(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	seedChatSession(t, store, "ses_chat")

	session, err := store.Chat().GetChatSession(ctx, "ses_chat")
	if err != nil {
		t.Fatal(err)
	}
	if session.ProviderHandle != "provider-handle" || session.PermissionMode != ChatPermissionFullAccess {
		t.Fatalf("chat session = %+v", session)
	}
	if err := store.Chat().SetProviderHandle(ctx, "ses_chat", "next-handle"); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().SetPermissionMode(ctx, "ses_chat", ChatPermissionAsk); err != nil {
		t.Fatal(err)
	}
	session, err = store.Chat().GetChatSession(ctx, "ses_chat")
	if err != nil {
		t.Fatal(err)
	}
	if session.ProviderHandle != "next-handle" || session.PermissionMode != ChatPermissionAsk {
		t.Fatalf("updated chat session = %+v", session)
	}

	record, err := store.Sessions().Get(ctx, "ses_chat")
	if err != nil {
		t.Fatal(err)
	}
	if record.Kind != SessionKindChat {
		t.Fatalf("session kind = %q", record.Kind)
	}
}

func TestChatItemsOrderAndUpsert(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	seedChatSession(t, store, "ses_items")

	first, err := store.Chat().AppendItem(ctx, ChatItem{
		SessionID: "ses_items", IncarnationID: "inc_items", TurnID: "turn_1",
		BridgeSeq: 1, ItemKey: "message-1", Kind: "assistant_message",
		Payload: `{"text":"one"}`, CreatedAt: testClock, UpdatedAt: testClock,
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.Chat().AppendItem(ctx, ChatItem{
		SessionID: "ses_items", IncarnationID: "inc_items", TurnID: "turn_1",
		BridgeSeq: 2, ItemKey: "tool-1", Kind: "tool",
		Payload: `{"status":"running"}`, CreatedAt: testClock, UpdatedAt: testClock,
	})
	if err != nil {
		t.Fatal(err)
	}
	if second <= first {
		t.Fatalf("ordinals = %d, %d", first, second)
	}
	updated, err := store.Chat().AppendItem(ctx, ChatItem{
		SessionID: "ses_items", IncarnationID: "inc_items", TurnID: "turn_1",
		BridgeSeq: 3, ItemKey: "tool-1", Kind: "tool",
		Payload: `{"status":"completed"}`, CreatedAt: testClock, UpdatedAt: testClock.Add(time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated != second {
		t.Fatalf("upsert ordinal = %d, want %d", updated, second)
	}

	items, hasMore, err := store.Chat().Items(ctx, "ses_items", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore || len(items) != 2 {
		t.Fatalf("items = %d, hasMore = %v", len(items), hasMore)
	}
	if items[0].Ordinal != first || items[1].Ordinal != second {
		t.Fatalf("order = %+v", items)
	}
	if items[1].Payload != `{"status":"completed"}` {
		t.Fatalf("updated payload = %q", items[1].Payload)
	}

	page, more, err := store.Chat().Items(ctx, "ses_items", second, 1)
	if err != nil {
		t.Fatal(err)
	}
	if more || len(page) != 1 || page[0].Ordinal != first {
		t.Fatalf("page = %+v, more = %v", page, more)
	}
}

func TestChatTurnsAndRequests(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	seedChatSession(t, store, "ses_turns")

	if err := store.Chat().CreateTurn(ctx, ChatTurn{
		TurnID: "turn_1", SessionID: "ses_turns", IncarnationID: "inc_turns",
		State: "streaming", Prompt: "hello", StartedAt: testClock,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().RecordRequest(ctx, ChatRequest{
		RequestID: "perm_1", SessionID: "ses_turns", IncarnationID: "inc_turns",
		TurnID: "turn_1", Kind: "permission", Payload: `{"title":"Allow?"}`,
		State: "pending", CreatedAt: testClock,
	}); err != nil {
		t.Fatal(err)
	}
	pending, err := store.Chat().PendingRequests(ctx, "ses_turns", "inc_turns")
	if err != nil {
		t.Fatal(err)
	}
	if len(pending) != 1 || pending[0].RequestID != "perm_1" {
		t.Fatalf("pending = %+v", pending)
	}
	ok, err := store.Chat().ResolveRequest(ctx, "ses_turns", "inc_turns", "perm_1",
		"answered", `{"decision":"allow"}`, testClock.Add(time.Second))
	if err != nil || !ok {
		t.Fatalf("resolve = %v, %v", ok, err)
	}
	ok, err = store.Chat().ResolveRequest(ctx, "ses_turns", "inc_turns", "perm_1",
		"answered", `{}`, testClock.Add(2*time.Second))
	if err != nil || ok {
		t.Fatalf("second resolve = %v, %v", ok, err)
	}

	if err := store.Chat().FinishTurn(ctx, "ses_turns", "inc_turns", "turn_1",
		"completed", "end_turn", "", "", `{"input":1}`, testClock.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	turns, err := store.Chat().Turns(ctx, "ses_turns")
	if err != nil {
		t.Fatal(err)
	}
	if len(turns) != 1 || turns[0].State != "completed" || turns[0].UsageJSON != `{"input":1}` {
		t.Fatalf("turns = %+v", turns)
	}
	// A provider usage update written while the turn runs survives settlement
	// even when FinishTurn itself does not carry usage.
	if err := store.Chat().CreateTurn(ctx, ChatTurn{
		TurnID: "turn_2", SessionID: "ses_turns", IncarnationID: "inc_turns",
		State: "streaming", Prompt: "usage", StartedAt: testClock,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().SetTurnUsage(ctx, "ses_turns", "inc_turns", "turn_2",
		`{"last":{"totalTokens":16000},"modelContextWindow":200000}`); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().FinishTurn(ctx, "ses_turns", "inc_turns", "turn_2",
		"completed", "end_turn", "", "", "", testClock.Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	turns, err = store.Chat().Turns(ctx, "ses_turns")
	if err != nil {
		t.Fatal(err)
	}
	if len(turns) != 2 || turns[1].UsageJSON != `{"last":{"totalTokens":16000},"modelContextWindow":200000}` {
		t.Fatalf("usage was not preserved: %+v", turns)
	}
}

func TestChatRecoveryAndCascade(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	seedChatSession(t, store, "ses_recovery")
	if err := store.Chat().CreateTurn(ctx, ChatTurn{
		TurnID: "turn_1", SessionID: "ses_recovery", IncarnationID: "inc_recovery",
		State: "streaming", Prompt: "hello", StartedAt: testClock,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().RecordRequest(ctx, ChatRequest{
		RequestID: "q_1", SessionID: "ses_recovery", IncarnationID: "inc_recovery",
		Kind: "question", Payload: `{}`, State: "pending", CreatedAt: testClock,
	}); err != nil {
		t.Fatal(err)
	}
	if n, err := store.Chat().FailOpenTurns(ctx, "host restarted", testClock); err != nil || n != 1 {
		t.Fatalf("fail open turns = %d, %v", n, err)
	}
	if n, err := store.Chat().ExpirePendingRequests(ctx, testClock); err != nil || n != 1 {
		t.Fatalf("expire requests = %d, %v", n, err)
	}
	turns, err := store.Chat().Turns(ctx, "ses_recovery")
	if err != nil {
		t.Fatal(err)
	}
	if turns[0].State != "failed" || turns[0].ErrorCode != "host_restarted" {
		t.Fatalf("turn = %+v", turns[0])
	}
	requests, err := store.Chat().Requests(ctx, "ses_recovery")
	if err != nil {
		t.Fatal(err)
	}
	if requests[0].State != "expired" {
		t.Fatalf("request = %+v", requests[0])
	}

	if err := store.Sessions().Delete(ctx, "ses_recovery"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Chat().GetChatSession(ctx, "ses_recovery"); err == nil {
		t.Fatal("chat session survived session delete")
	}
	items, _, err := store.Chat().Items(ctx, "ses_recovery", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 {
		t.Fatalf("items survived cascade: %+v", items)
	}
}

func TestChatSchemaMigratesFromV4(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{schemaV1, schemaV2, schemaV3, schemaV4} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 4"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var columns int
	if err := store.db.QueryRow(`SELECT count(*) FROM pragma_table_info('sessions') WHERE name = 'kind'`).Scan(&columns); err != nil {
		t.Fatal(err)
	}
	if columns != 1 {
		t.Fatalf("sessions.kind columns = %d", columns)
	}
	if _, err := store.db.Exec(`SELECT count(*) FROM chat_items`); err != nil {
		t.Fatalf("chat_items: %v", err)
	}
	if _, err := store.db.Exec(`SELECT count(*) FROM chat_queue`); err != nil {
		t.Fatalf("chat_queue: %v", err)
	}
}

func TestChatQueueRoundTrip(t *testing.T) {
	store := openTestStore(t)
	seedChatSession(t, store, "ses_queue")
	ctx := context.Background()
	now := testClock
	first, err := store.Chat().EnqueueQueuedPrompt(ctx, ChatQueueItem{
		QueueID: "que_1", SessionID: "ses_queue", Text: "first", Author: "desk",
		CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if first.Position != 1 || first.State != "queued" {
		t.Fatalf("first = %+v", first)
	}
	second, err := store.Chat().EnqueueQueuedPrompt(ctx, ChatQueueItem{
		QueueID: "que_2", SessionID: "ses_queue", Text: "second", Author: "web",
		CreatedAt: now, UpdatedAt: now,
	})
	if err != nil || second.Position != 2 {
		t.Fatalf("second = %+v, %v", second, err)
	}
	queue, err := store.Chat().QueuedPrompts(ctx, "ses_queue")
	if err != nil || len(queue) != 2 || queue[0].QueueID != "que_1" {
		t.Fatalf("queue = %+v, %v", queue, err)
	}
	if err := store.Chat().UpdateQueuedPrompt(ctx, "ses_queue", "que_1", "edited", now); err != nil {
		t.Fatal(err)
	}
	next, ok, err := store.Chat().NextQueuedPrompt(ctx, "ses_queue")
	if err != nil || !ok || next.Text != "edited" {
		t.Fatalf("next = %+v, %v, %v", next, ok, err)
	}
	if err := store.Chat().MarkQueuedPromptSubmitted(ctx, "ses_queue", "que_1", now); err != nil {
		t.Fatal(err)
	}
	if err := store.Chat().DeleteQueuedPrompt(ctx, "ses_queue", "que_2"); err != nil {
		t.Fatal(err)
	}
	queue, err = store.Chat().QueuedPrompts(ctx, "ses_queue")
	if err != nil || len(queue) != 0 {
		t.Fatalf("queue after = %+v, %v", queue, err)
	}
	if err := store.Chat().DeleteQueuedPrompt(ctx, "ses_queue", "que_2"); err == nil {
		t.Fatal("deleting an absent queue item succeeded")
	}
}

func TestChatScopedItemsAndIncarnationWork(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	seedChatSession(t, store, "ses_work")
	appendItem := func(key, kind, payload, agentID string, seq int64) int64 {
		t.Helper()
		ordinal, err := store.Chat().AppendItem(ctx, ChatItem{
			SessionID: "ses_work", IncarnationID: "inc_work", TurnID: "turn_1",
			BridgeSeq: seq, ItemKey: key, Kind: kind, Payload: payload,
			AgentID: agentID, CreatedAt: testClock, UpdatedAt: testClock,
		})
		if err != nil {
			t.Fatal(err)
		}
		return ordinal
	}
	mainOrdinal := appendItem("message:m1", "message.completed", `{"messageId":"m1","text":"main"}`, "", 1)
	childFirst := appendItem("agent:agent_1:message:cm1", "message.completed",
		`{"messageId":"cm1","text":"child","agentId":"agent_1"}`, "agent_1", 2)
	childSecond := appendItem("agent:agent_1:tool:ct1", "tool.started",
		`{"toolCallId":"ct1","name":"Read","agentId":"agent_1"}`, "agent_1", 3)
	if childSecond <= childFirst {
		t.Fatalf("child ordinals = %d, %d", childFirst, childSecond)
	}

	items, hasMore, err := store.Chat().Items(ctx, "ses_work", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore || len(items) != 1 || items[0].Ordinal != mainOrdinal || items[0].AgentID != "" {
		t.Fatalf("main items = %+v, hasMore = %v", items, hasMore)
	}
	sub, hasMore, err := store.Chat().SubagentItems(ctx, "ses_work", "agent_1", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore || len(sub) != 2 || sub[0].Ordinal != childFirst || sub[1].Ordinal != childSecond {
		t.Fatalf("subagent items = %+v, hasMore = %v", sub, hasMore)
	}
	if sub[0].AgentID != "agent_1" || sub[1].AgentID != "agent_1" {
		t.Fatalf("subagent scope = %+v", sub)
	}
	page, hasMore, err := store.Chat().SubagentItems(ctx, "ses_work", "agent_1", 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !hasMore || len(page) != 1 || page[0].Ordinal != childSecond {
		t.Fatalf("subagent newest page = %+v, hasMore = %v", page, hasMore)
	}
	older, hasMore, err := store.Chat().SubagentItems(ctx, "ses_work", "agent_1", page[0].Ordinal, 10)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore || len(older) != 1 || older[0].Ordinal != childFirst {
		t.Fatalf("subagent older page = %+v, hasMore = %v", older, hasMore)
	}
	if missing, more, err := store.Chat().SubagentItems(ctx, "ses_work", "agent_missing", 0, 10); err != nil || more || len(missing) != 0 {
		t.Fatalf("missing subagent items = %+v, more = %v, err = %v", missing, more, err)
	}

	taskOrdinal := appendItem("background-task:task_1", "background_task.updated",
		`{"id":"task_1","taskId":"task_1","kind":"command","label":"dev","state":"working"}`, "", 4)
	agentOrdinal := appendItem("subagent:agent_1", "subagent.updated",
		`{"id":"agent_1","groupId":"turn_1","label":"Audit","state":"working"}`, "", 5)
	doneOrdinal := appendItem("background-task:task_2", "background_task.updated",
		`{"id":"task_2","taskId":"task_2","kind":"command","label":"done","state":"done"}`, "", 6)
	settledAt := testClock.Add(time.Minute)
	updated, err := store.Chat().SettleIncarnationWork(ctx, "ses_work", "inc_work", "idle", "stopped", settledAt)
	if err != nil {
		t.Fatal(err)
	}
	if len(updated) != 2 {
		t.Fatalf("settled work = %+v", updated)
	}
	byOrdinal := make(map[int64]ChatItem, len(updated))
	for _, item := range updated {
		byOrdinal[item.Ordinal] = item
	}
	if _, ok := byOrdinal[doneOrdinal]; ok {
		t.Fatal("settled work was rewritten")
	}
	if task, ok := byOrdinal[taskOrdinal]; !ok || !strings.Contains(task.Payload, `"state":"idle"`) ||
		!strings.Contains(task.Payload, `"settledAt":`) {
		t.Fatalf("settled task = %+v", task)
	}
	if agent, ok := byOrdinal[agentOrdinal]; !ok || !strings.Contains(agent.Payload, `"state":"stopped"`) ||
		!strings.Contains(agent.Payload, `"settledAt":`) {
		t.Fatalf("settled subagent = %+v", agent)
	}
	all, _, err := store.Chat().Items(ctx, "ses_work", 0, 20)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range all {
		if item.Ordinal == taskOrdinal && !strings.Contains(item.Payload, `"state":"idle"`) {
			t.Fatalf("persisted task = %+v", item)
		}
		if item.Ordinal == doneOrdinal && !strings.Contains(item.Payload, `"state":"done"`) {
			t.Fatalf("persisted done task = %+v", item)
		}
	}
}

func TestChatSchemaMigratesV7ToV8(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6, schemaV7} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 7"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO chat_items (
		session_id, incarnation_id, turn_id, bridge_seq, item_key, kind, payload, created_at, updated_at
	) VALUES ('ses_old', 'inc_old', 'turn_old', 1, 'message:old', 'message.completed', '{}', 1, 1)`); err != nil {
		t.Fatalf("insert legacy item: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var agentColumns int
	if err := store.db.QueryRow(
		`SELECT count(*) FROM pragma_table_info('chat_items') WHERE name = 'agent_id'`,
	).Scan(&agentColumns); err != nil {
		t.Fatal(err)
	}
	if agentColumns != 1 {
		t.Fatalf("chat_items.agent_id columns = %d", agentColumns)
	}
	var indexes int
	if err := store.db.QueryRow(
		`SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'chat_items_session_agent_ordinal_idx'`,
	).Scan(&indexes); err != nil {
		t.Fatal(err)
	}
	if indexes != 1 {
		t.Fatalf("scope index count = %d", indexes)
	}
	var agentID string
	if err := store.db.QueryRow(
		`SELECT agent_id FROM chat_items WHERE session_id = 'ses_old'`,
	).Scan(&agentID); err != nil {
		t.Fatal(err)
	}
	if agentID != "" {
		t.Fatalf("legacy agent_id = %q", agentID)
	}
}
