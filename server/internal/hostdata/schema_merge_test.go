package hostdata

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

func seedHostSchemas(t *testing.T, path string, schemas ...string) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, schema := range schemas {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
}

func hostdataColumnSet(t *testing.T, db *sql.DB, table string) map[string]bool {
	t.Helper()
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return cols
}

func TestMigrateV17MigratesV15ProfileWithBotIdentityAndOwnerRuntime(t *testing.T) {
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
	if _, err := db.Exec(`INSERT INTO bots (id, name, role, avatar_shape, avatar_color, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_legacy', 'Legacy', 'Chief', 'hex', 'cobalt', 'claude', '/bots/bot_legacy', '/bots/bot_legacy', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 15"); err != nil {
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
	var version int
	if err := store.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	if cols := hostdataColumnSet(t, store.db, "bots"); !cols["avatar_sprite"] || !cols["avatar_accent"] {
		t.Fatalf("bots columns = %v", cols)
	}
	var ownerTable int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='session_owner_runtime'`).Scan(&ownerTable); err != nil {
		t.Fatal(err)
	}
	if ownerTable != 1 {
		t.Fatal("session_owner_runtime table missing after v15 migration")
	}
	bot, err := store.Bots().Get(context.Background(), "bot_legacy")
	if err != nil {
		t.Fatal(err)
	}
	if bot.Name != "Legacy" || bot.AvatarShape != "hex" || bot.AvatarColor != "cobalt" || bot.AvatarSprite != "" || bot.AvatarAccent != "" {
		t.Fatalf("legacy bot after migration = %+v", bot)
	}
	if _, err := store.db.Exec(`INSERT INTO session_owner_runtime
		(session_id, incarnation_id, slot_id, daemon_version, daemon_protocol, runtime_id, acked_seq, updated_at)
		VALUES ('ses_x', 'inc_x', 'slot_x', '0.105.0', 1, 'rt_x', 0, 1)`); err == nil {
		t.Fatal("owner runtime row inserted without session FK unexpectedly succeeded")
	}
}

func TestMigrateV17UpgradesMasterV16ProfilePreservingBotIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	seedHostSchemas(t, path,
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13, schemaV14, schemaV15, schemaV16,
	)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO bots (id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_master', 'Master', 'Lead', 'orb', 'ink', 'brace', 'slate', 'claude', '/bots/bot_master', '/bots/bot_master', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 16"); err != nil {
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
	var version int
	if err := store.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	bot, err := store.Bots().Get(context.Background(), "bot_master")
	if err != nil {
		t.Fatal(err)
	}
	if bot.AvatarSprite != "brace" || bot.AvatarAccent != "slate" {
		t.Fatalf("master v16 bot identity lost: %+v", bot)
	}
	var ownerTable int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='session_owner_runtime'`).Scan(&ownerTable); err != nil {
		t.Fatal(err)
	}
	if ownerTable != 1 {
		t.Fatal("session_owner_runtime table missing after master v16 migration")
	}
}

func TestMigrateV17HealsFeatureV16OwnerTableWithoutBotIdentityColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	seedHostSchemas(t, path,
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13, schemaV14, schemaV15, schemaV17,
	)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO bots (id, name, role, avatar_shape, avatar_color, harness, workspace_path, workspace_path_key, created_at, updated_at)
		 VALUES ('bot_feature', 'Feature', 'Member', 'bloom', 'rose', 'claude', '/bots/bot_feature', '/bots/bot_feature', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 16"); err != nil {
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
	var version int
	if err := store.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	if cols := hostdataColumnSet(t, store.db, "bots"); !cols["avatar_sprite"] || !cols["avatar_accent"] {
		t.Fatalf("feature v16 profile was not healed with bot identity columns: %v", cols)
	}
	bot, err := store.Bots().Get(context.Background(), "bot_feature")
	if err != nil {
		t.Fatal(err)
	}
	if bot.AvatarShape != "bloom" || bot.AvatarColor != "rose" || bot.AvatarSprite != "" || bot.AvatarAccent != "" {
		t.Fatalf("feature bot after healing = %+v", bot)
	}
}
