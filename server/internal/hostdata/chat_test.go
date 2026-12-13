package hostdata

import (
	"context"
	"database/sql"
	"path/filepath"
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
