package api

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestSchemaV2MigrationPreservesV1Data(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schemaV1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 1"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO hosts
(id, name, token_hash, token_prefix, created_at)
VALUES ('hst_old', 'old host', ?, 'hstt_old', 1)`, []byte("old-hash")); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var version int
	if err := st.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	var hosts int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM hosts`).Scan(&hosts); err != nil {
		t.Fatal(err)
	}
	if hosts != 1 {
		t.Fatalf("hosts = %d, want 1", hosts)
	}
	var users int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users); err != nil {
		t.Fatal(err)
	}
	if users != 0 {
		t.Fatalf("users = %d, want 0", users)
	}
	if err := st.migrate(); err != nil {
		t.Fatalf("second migrate: %v", err)
	}
}

func TestSchemaV6AddsCleanedAt(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{schemaV1, schemaV2, schemaV3, schemaV4, schemaV5} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 5"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, err := st.db.Query(`PRAGMA table_info(bot_dispatches)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			t.Fatal(err)
		}
		if name != "cleaned_at" {
			continue
		}
		found = true
		if notNull != 1 || !defaultValue.Valid || defaultValue.String != "0" {
			t.Fatalf("cleaned_at column = notNull:%d default:%v", notNull, defaultValue)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !found {
		t.Fatal("cleaned_at column was not added")
	}
}

func TestSchemaV8AddsReplyModeDefaultingToMentions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6, schemaV7} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 7"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO hosts
(id, name, token_hash, token_prefix, created_at)
VALUES ('hst_old', 'old host', ?, 'hstt_old', 1)`, []byte("old-hash")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO bot_groups
(id, host_id, name, folder, workspace_path, stopped, created_at, updated_at)
VALUES ('grp_old', 'hst_old', 'Old room', 'group-old', '/data/group-old', 0, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, err := st.db.Query(`PRAGMA table_info(bot_groups)`)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			t.Fatal(err)
		}
		if name != "reply_mode" {
			continue
		}
		found = true
		if notNull != 1 || !defaultValue.Valid || (defaultValue.String != "" && defaultValue.String != "''") {
			t.Fatalf("reply_mode column = notNull:%d default:%v", notNull, defaultValue)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	rows.Close()
	if !found {
		t.Fatal("reply_mode column was not added")
	}
	rec, err := st.getBotGroup(context.Background(), "grp_old")
	if err != nil {
		t.Fatal(err)
	}
	if rec.ReplyMode.Kind != groupReplyModeMentions || rec.ReplyMode.BotID != "" {
		t.Fatalf("migrated replyMode = %+v", rec.ReplyMode)
	}
	if err := st.updateBotGroupReplyMode(context.Background(), "grp_old",
		BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_nova"}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	rec, err = st.getBotGroup(context.Background(), "grp_old")
	if err != nil {
		t.Fatal(err)
	}
	if rec.ReplyMode != (BotGroupReplyMode{Kind: groupReplyModeBot, BotID: "bot_nova"}) {
		t.Fatalf("stored replyMode = %+v", rec.ReplyMode)
	}
}

func TestFirstAdminIsTransactional(t *testing.T) {
	st, err := openStore(filepath.Join(t.TempDir(), "api.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	auth := newAuthStore(st, func() time.Time { return time.Now() })
	user := User{
		ID: "usr_one", Name: "One", Username: "one",
		PasswordHash: "hash", Role: "admin", Status: "active", CreatedAt: 1, UpdatedAt: 1,
	}
	session := AuthSession{
		ID: "as_one", UserID: user.ID, TokenHash: []byte("token"),
		CSRFHash: []byte("csrf"), CreatedAt: 1, LastSeenAt: 1, ExpiresAt: 2,
	}
	if err := auth.createFirstAdmin(context.Background(), user, session); err != nil {
		t.Fatal(err)
	}
	if err := auth.createFirstAdmin(context.Background(), user, session); !errors.Is(err, ErrSetupComplete) {
		t.Fatalf("second createFirstAdmin = %v, want ErrSetupComplete", err)
	}
}
