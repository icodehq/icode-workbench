package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

const (
	DefaultTestManageBotsMaxSubBots = 5
	DefaultTestManageBotsMaxDepth   = 1
)

func testBot(id string) Bot {
	return Bot{
		ID:                   id,
		Name:                 "Nova",
		Role:                 "Chief of Staff",
		AvatarShape:          "orb",
		AvatarColor:          "ink",
		Harness:              "claude",
		ProviderID:           "prov_1",
		PermissionMode:       string(ChatPermissionAsk),
		Model:                "claude-sonnet-4-5",
		Instructions:         "Keep it short.",
		WorkspacePath:        "/bots/" + id,
		WorkspacePathKey:     "/bots/" + id,
		WorkspaceManaged:     true,
		CoordinatorApprovals: true,
		CreatedAt:            testClock,
		UpdatedAt:            testClock,
	}
}

func TestBotStoreRoundTripAndSessionTarget(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	bot := testBot("bot_nova")
	if err := store.Bots().Insert(ctx, bot); err != nil {
		t.Fatal(err)
	}
	got, err := store.Bots().Get(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != bot.Name || got.Role != bot.Role || got.PermissionMode != bot.PermissionMode ||
		got.Model != bot.Model || got.Instructions != bot.Instructions ||
		got.WorkspacePath != bot.WorkspacePath || !got.WorkspaceManaged || !got.CoordinatorApprovals {
		t.Fatalf("bot = %+v", got)
	}
	got.Name = "Nova II"
	got.Instructions = "Updated."
	got.WorkspaceManaged = false
	got.CoordinatorApprovals = false
	if err := store.Bots().Update(ctx, got); err != nil {
		t.Fatal(err)
	}
	after, err := store.Bots().Get(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if after.Name != "Nova II" || after.Instructions != "Updated." || after.WorkspaceManaged || after.CoordinatorApprovals {
		t.Fatalf("updated = %+v", after)
	}
	if err := store.Bots().Touch(ctx, "bot_nova", testClock.AddDate(0, 0, 1)); err != nil {
		t.Fatal(err)
	}

	home := Session{
		ID: "ses_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
		Kind: SessionKindChat, Harness: "claude", State: SessionStateStarting,
		IncarnationID: "inc_home", CreatedAt: testClock, UpdatedAt: testClock,
	}
	if err := store.WithTx(ctx, func(tx *Tx) error {
		if _, err := tx.CreateBotSession(ctx, home); err != nil {
			return err
		}
		return tx.Chat().InsertChatSession(ctx, ChatSession{
			SessionID: "ses_home", PermissionMode: ChatPermissionAsk, Model: "claude-sonnet-4-5",
		})
	}); err != nil {
		t.Fatal(err)
	}
	side := home
	side.ID = "ses_side"
	side.BotHome = false
	side.Archived = true
	side.IncarnationID = "inc_side"
	if err := store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateBotSession(ctx, side)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	chats, err := store.Sessions().ListByBot(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if len(chats) != 1 || chats[0].ID != "ses_home" || !chats[0].BotHome {
		t.Fatalf("active chats = %+v", chats)
	}
	allChats, err := store.Sessions().ListAllByBot(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if len(allChats) != 2 || allChats[0].ID != "ses_home" || allChats[1].ID != "ses_side" || !allChats[1].Archived {
		t.Fatalf("all chats = %+v", allChats)
	}
	chatSession, err := store.Chat().GetChatSession(ctx, "ses_home")
	if err != nil {
		t.Fatal(err)
	}
	if chatSession.Model != "claude-sonnet-4-5" || chatSession.PermissionMode != ChatPermissionAsk {
		t.Fatalf("chat session = %+v", chatSession)
	}

	// Exactly one Home chat per Bot.
	duplicateHome := home
	duplicateHome.ID = "ses_home_2"
	duplicateHome.IncarnationID = "inc_home_2"
	if err := store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateBotSession(ctx, duplicateHome)
		return err
	}); err == nil {
		t.Fatal("second Home chat succeeded")
	}

	// A Bot session may not also target a worktree.
	mixed := home
	mixed.ID = "ses_mixed"
	mixed.WorktreeID = "wt_any"
	if err := store.Sessions().Insert(ctx, mixed); err == nil {
		t.Fatal("session with both bot and worktree targets succeeded")
	}

	// Deleting a Bot still referenced by sessions is restricted.
	if err := store.Bots().Delete(ctx, "bot_nova"); err == nil {
		t.Fatal("deleted Bot with sessions")
	}

	// Duplicate workspace path keys conflict.
	dup := testBot("bot_duplicate")
	dup.WorkspacePathKey = bot.WorkspacePathKey
	if err := store.Bots().Insert(ctx, dup); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate workspace error = %v", err)
	}
}

func TestMigrateV10ToV11PreservesSessionsAndChats(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5,
		schemaV6, schemaV7, schemaV8, schemaV9, schemaV10,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	for _, statement := range []string{
		`INSERT INTO repositories (id, path, path_key, name, default_branch, created_at, updated_at)
		 VALUES ('repo_1', '/repo', '/repo', 'Repo', 'main', 1, 1)`,
		`INSERT INTO worktrees (id, repo_id, kind, path, path_key, branch, base_ref, base_oid, state, created_at, updated_at)
		 VALUES ('wt_1', 'repo_1', 'primary', '/repo', '/repo', 'main', 'main', 'abc', 'ready', 1, 1)`,
		`INSERT INTO sessions (id, worktree_id, title, kind, harness, provider_id, approval_mode, cwd, state, incarnation_id, created_at, updated_at)
		 VALUES ('ses_old', 'wt_1', 'Old chat', 'chat', 'claude', NULL, 'default', '', 'exited', 'inc_old', 1, 1)`,
		`INSERT INTO chat_sessions (session_id, provider_handle, permission_mode)
		 VALUES ('ses_old', 'handle', 'ask')`,
		"PRAGMA user_version = 10",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v10: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var version, foreignKeys int
	if err := store.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	if err := store.db.QueryRow("PRAGMA foreign_keys").Scan(&foreignKeys); err != nil {
		t.Fatal(err)
	}
	if foreignKeys != 1 {
		t.Fatalf("foreign_keys = %d, want 1", foreignKeys)
	}
	old, err := store.Sessions().Get(context.Background(), "ses_old")
	if err != nil {
		t.Fatal(err)
	}
	if old.WorktreeID != "wt_1" || old.BotID != "" || old.BotHome || old.Archived || old.Title != "Old chat" {
		t.Fatalf("migrated session = %+v", old)
	}
	chatSession, err := store.Chat().GetChatSession(context.Background(), "ses_old")
	if err != nil {
		t.Fatal(err)
	}
	if chatSession.Model != "" || chatSession.PermissionMode != ChatPermissionAsk {
		t.Fatalf("migrated chat session = %+v", chatSession)
	}
	if _, err := store.Bots().List(context.Background()); err != nil {
		t.Fatalf("bots table missing: %v", err)
	}
	if err := store.Chat().CreateTurn(context.Background(), ChatTurn{
		TurnID: "trn_origin", SessionID: "ses_old", IncarnationID: "inc_old",
		State: "completed", Prompt: "p", AttachmentsJSON: "[]",
		Origin: "worker", OriginRef: "wrk_1", StartedAt: testClock,
	}); err != nil {
		t.Fatalf("chat_turns origin columns missing: %v", err)
	}
	turns, err := store.Chat().Turns(context.Background(), "ses_old")
	if err != nil || len(turns) != 1 || turns[0].Origin != "worker" || turns[0].OriginRef != "wrk_1" {
		t.Fatalf("migrated turns = %+v, %v", turns, err)
	}
	// The rebuilt sessions table accepts Bot targets and keeps foreign keys live.
	bot := testBot("bot_after")
	if err := store.Bots().Insert(context.Background(), bot); err != nil {
		t.Fatalf("insert bot: %v", err)
	}
	orphan := Session{
		ID: "ses_orphan", BotID: "bot_missing", BotHome: false, Title: "Orphan",
		Kind: SessionKindChat, Harness: "claude", State: SessionStateStarting,
		IncarnationID: "inc_orphan", CreatedAt: testClock, UpdatedAt: testClock,
	}
	if err := store.WithTx(context.Background(), func(tx *Tx) error {
		_, err := tx.CreateBotSession(context.Background(), orphan)
		return err
	}); err == nil {
		t.Fatal("orphan bot session succeeded")
	}
}

func TestMigrateV13ArchivesSideChatsAndKeepsData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	for _, statement := range []string{
		`INSERT INTO bots (id, name, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_nova', 'Nova', 'claude', '/bots/bot_nova', '/bots/bot_nova', 1, 1)`,
		`INSERT INTO sessions (id, worktree_id, bot_id, bot_home, title, kind, harness, state, incarnation_id, created_at, updated_at)
		 VALUES ('ses_home', NULL, 'bot_nova', 1, 'Nova', 'chat', 'claude', 'exited', 'inc_home', 1, 1)`,
		`INSERT INTO sessions (id, worktree_id, bot_id, bot_home, title, kind, harness, state, incarnation_id, created_at, updated_at)
		 VALUES ('ses_side', NULL, 'bot_nova', 0, 'Release checklist', 'chat', 'claude', 'exited', 'inc_side', 2, 2)`,
		"PRAGMA user_version = 13",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v13: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()
	active, err := store.Sessions().ListByBot(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 1 || active[0].ID != "ses_home" || active[0].Archived {
		t.Fatalf("active chats = %+v", active)
	}
	all, err := store.Sessions().ListAllByBot(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 {
		t.Fatalf("all chats = %+v", all)
	}
	byID := map[string]Session{}
	for _, chat := range all {
		byID[chat.ID] = chat
	}
	if byID["ses_home"].Archived {
		t.Fatalf("home archived: %+v", byID["ses_home"])
	}
	if side := byID["ses_side"]; !side.Archived || side.Title != "Release checklist" {
		t.Fatalf("side = %+v", side)
	}
	// Archiving the old home frees the active-home slot for a replacement.
	home := byID["ses_home"]
	if err := store.Sessions().SetArchived(ctx, home.ID, true, testClock); err != nil {
		t.Fatal(err)
	}
	replacement := home
	replacement.ID = "ses_fresh"
	replacement.WorktreeID = ""
	replacement.BotID = "bot_nova"
	replacement.BotHome = true
	replacement.Archived = false
	replacement.State = SessionStateStarting
	replacement.IncarnationID = "inc_fresh"
	if err := store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateBotSession(ctx, replacement)
		return err
	}); err != nil {
		t.Fatalf("create replacement home: %v", err)
	}
}

func TestBotStoreStoresPromptSpriteIdentity(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	bot := testBot("bot_atlas")
	bot.AvatarSprite = "at"
	bot.AvatarAccent = "teal"
	if err := store.Bots().Insert(ctx, bot); err != nil {
		t.Fatal(err)
	}
	got, err := store.Bots().Get(ctx, "bot_atlas")
	if err != nil {
		t.Fatal(err)
	}
	if got.AvatarSprite != "at" || got.AvatarAccent != "teal" {
		t.Fatalf("avatar identity = %q/%q", got.AvatarSprite, got.AvatarAccent)
	}
	if got.AvatarShape != bot.AvatarShape || got.AvatarColor != bot.AvatarColor {
		t.Fatalf("legacy fields changed: %+v", got)
	}
	got.AvatarSprite = "brace"
	got.AvatarAccent = "slate"
	if err := store.Bots().Update(ctx, got); err != nil {
		t.Fatal(err)
	}
	after, err := store.Bots().Get(ctx, "bot_atlas")
	if err != nil {
		t.Fatal(err)
	}
	if after.AvatarSprite != "brace" || after.AvatarAccent != "slate" {
		t.Fatalf("updated avatar identity = %q/%q", after.AvatarSprite, after.AvatarAccent)
	}
}

func TestMigrateV16AddsAvatarIdentityColumnsWithoutRewritingLegacyRows(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13, schemaV14, schemaV15,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	for _, statement := range []string{
		`INSERT INTO bots (id, name, role, avatar_shape, avatar_color, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_nova', 'Nova', 'Chief of Staff', 'hex', 'cobalt', 'claude', '/bots/bot_nova', '/bots/bot_nova', 1, 1)`,
		"PRAGMA user_version = 15",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v15: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var version int
	if err := store.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	ctx := context.Background()
	legacy, err := store.Bots().Get(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if legacy.Name != "Nova" || legacy.Role != "Chief of Staff" || legacy.AvatarShape != "hex" || legacy.AvatarColor != "cobalt" {
		t.Fatalf("legacy row rewritten: %+v", legacy)
	}
	if legacy.AvatarSprite != "" || legacy.AvatarAccent != "" {
		t.Fatalf("migration should leave new columns empty for legacy rows: %+v", legacy)
	}
	fresh := testBot("bot_fresh")
	fresh.AvatarSprite = "glob"
	fresh.AvatarAccent = "plum"
	if err := store.Bots().Insert(ctx, fresh); err != nil {
		t.Fatalf("insert after migration: %v", err)
	}
}

func TestBotStoreStoresManageBotsAndLineage(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	bot := testBot("bot_yancy")
	bot.ManageBotsEnabled = true
	bot.ManageBotsMaxSubBots = 7
	bot.ManageBotsMaxDepth = 0
	bot.CreatedByHostID = "hst_parent"
	bot.CreatedByBotID = "bot_parent"
	if err := store.Bots().Insert(ctx, bot); err != nil {
		t.Fatal(err)
	}
	got, err := store.Bots().Get(ctx, "bot_yancy")
	if err != nil {
		t.Fatal(err)
	}
	if !got.ManageBotsEnabled || got.ManageBotsMaxSubBots != 7 || got.ManageBotsMaxDepth != 0 ||
		got.CreatedByHostID != "hst_parent" || got.CreatedByBotID != "bot_parent" {
		t.Fatalf("stored bot = %+v", got)
	}
	got.ManageBotsMaxSubBots = 3
	if err := store.Bots().Update(ctx, got); err != nil {
		t.Fatal(err)
	}
	after, err := store.Bots().Get(ctx, "bot_yancy")
	if err != nil || after.ManageBotsMaxSubBots != 3 || after.CreatedByBotID != "bot_parent" {
		t.Fatalf("updated bot = %+v, %v", after, err)
	}
}

func TestMigrateV18AddsManageBotsDefaultsWithoutRewritingV17Rows(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13, schemaV14, schemaV15, schemaV16, schemaV17,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	for _, statement := range []string{
		`INSERT INTO bots (id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_nova', 'Nova', 'Chief of Staff', 'hex', 'cobalt', 'at', 'teal', 'claude', '/bots/bot_nova', '/bots/bot_nova', 1, 1)`,
		"PRAGMA user_version = 17",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v17: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var version int
	if err := store.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	if schemaVersion != 18 {
		t.Fatalf("schemaVersion = %d, want 18", schemaVersion)
	}
	ctx := context.Background()
	legacy, err := store.Bots().Get(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if legacy.Name != "Nova" || legacy.AvatarSprite != "at" || legacy.AvatarAccent != "teal" {
		t.Fatalf("legacy row rewritten: %+v", legacy)
	}
	if legacy.ManageBotsEnabled || legacy.ManageBotsMaxSubBots != DefaultTestManageBotsMaxSubBots ||
		legacy.ManageBotsMaxDepth != DefaultTestManageBotsMaxDepth {
		t.Fatalf("manageBots defaults = %+v", legacy)
	}
	if legacy.CreatedByHostID != "" || legacy.CreatedByBotID != "" {
		t.Fatalf("lineage defaults = %+v", legacy)
	}
	fresh := testBot("bot_fresh")
	fresh.ManageBotsEnabled = true
	fresh.ManageBotsMaxSubBots = 20
	fresh.ManageBotsMaxDepth = 1
	if err := store.Bots().Insert(ctx, fresh); err != nil {
		t.Fatalf("insert after migration: %v", err)
	}
	got, err := store.Bots().Get(ctx, "bot_fresh")
	if err != nil || !got.ManageBotsEnabled || got.ManageBotsMaxSubBots != 20 {
		t.Fatalf("fresh row = %+v, %v", got, err)
	}
}
