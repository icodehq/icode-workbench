package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func TestGroupWorkspaceStoreRoundTrip(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	rec := GroupWorkspace{
		ID: "grp_release", Name: "Release room", Folder: "group-release-room",
		WorkspacePath:    "/data/bots/group-release-room",
		WorkspacePathKey: "/data/bots/group-release-room",
		CreatedAt:        testClock, UpdatedAt: testClock,
	}
	if err := store.Groups().Insert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	got, err := store.Groups().Get(ctx, "grp_release")
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != rec.Name || got.Folder != rec.Folder || got.WorkspacePath != rec.WorkspacePath {
		t.Fatalf("group workspace = %+v", got)
	}
	byFolder, err := store.Groups().GetByFolder(ctx, "group-release-room")
	if err != nil || byFolder.ID != rec.ID {
		t.Fatalf("by folder = %+v, %v", byFolder, err)
	}
	list, err := store.Groups().List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if err := store.Groups().Touch(ctx, rec.ID, testClock.AddDate(0, 0, 1)); err != nil {
		t.Fatal(err)
	}
	if err := store.Groups().Delete(ctx, rec.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Groups().Get(ctx, rec.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after delete error = %v", err)
	}
	// Duplicate folder is rejected.
	dup := rec
	dup.ID = "grp_other"
	if err := store.Groups().Insert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	dup.WorkspacePathKey = "/data/bots/other"
	if err := store.Groups().Insert(ctx, dup); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate folder error = %v", err)
	}
}

func TestGroupSeatsExcludedFromBotListings(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	bot := testBot("bot_nova")
	if err := store.Bots().Insert(ctx, bot); err != nil {
		t.Fatal(err)
	}
	home := Session{
		ID: "ses_home", BotID: "bot_nova", BotHome: true, Title: "Nova",
		Kind: SessionKindChat, Harness: "claude", State: SessionStateStarting,
		IncarnationID: "inc_home", CreatedAt: testClock, UpdatedAt: testClock,
	}
	seat := home
	seat.ID = "ses_seat"
	seat.BotHome = false
	seat.GroupID = "grp_release"
	seat.Title = "Release room — Nova"
	seat.IncarnationID = "inc_seat"
	for _, rec := range []Session{home, seat} {
		if err := store.WithTx(ctx, func(tx *Tx) error {
			if _, err := tx.CreateBotSession(ctx, rec); err != nil {
				return err
			}
			return tx.Chat().InsertChatSession(ctx, ChatSession{
				SessionID: rec.ID, PermissionMode: ChatPermissionAsk,
			})
		}); err != nil {
			t.Fatal(err)
		}
	}
	active, err := store.Sessions().ListByBot(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 1 || active[0].ID != "ses_home" {
		t.Fatalf("active bot chats = %+v", active)
	}
	all, err := store.Sessions().ListAllByBot(ctx, "bot_nova")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 {
		t.Fatalf("all bot chats = %+v", all)
	}
	seatRec, err := store.Sessions().Get(ctx, "ses_seat")
	if err != nil || seatRec.GroupID != "grp_release" {
		t.Fatalf("seat = %+v, %v", seatRec, err)
	}
	byGroup, err := store.Sessions().ListByBotGroup(ctx, "bot_nova", "grp_release")
	if err != nil || len(byGroup) != 1 || byGroup[0].ID != "ses_seat" {
		t.Fatalf("by group = %+v, %v", byGroup, err)
	}
}

func TestMigrateV15AddsGroupWorkspaces(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13, schemaV14,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	for _, statement := range []string{
		`INSERT INTO bots (id, name, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_nova', 'Nova', 'claude', '/bots/bot_nova', '/bots/bot_nova', 1, 1)`,
		`INSERT INTO sessions (id, worktree_id, bot_id, bot_home, archived, title, kind, harness, state, created_at, updated_at)
		 VALUES ('ses_legacy', NULL, 'bot_nova', 1, 0, 'Nova', 'chat', 'claude', 'exited', 1, 1)`,
		"PRAGMA user_version = 14",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v14: %v", err)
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
	rec, err := store.Sessions().Get(context.Background(), "ses_legacy")
	if err != nil || rec.GroupID != "" || !rec.BotHome {
		t.Fatalf("legacy seat = %+v, %v", rec, err)
	}
	if err := store.Groups().Insert(context.Background(), GroupWorkspace{
		ID: "grp_1", Name: "Room", Folder: "group-room",
		WorkspacePath: "/bots/group-room", WorkspacePathKey: "/bots/group-room",
		CreatedAt: testClock, UpdatedAt: testClock,
	}); err != nil {
		t.Fatalf("insert group workspace: %v", err)
	}
}
