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

func TestSchemaV9AddsGroupAttachments(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6, schemaV7, schemaV8,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 8"); err != nil {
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
	var version int
	if err := st.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("user_version = %d, want %d", version, schemaVersion)
	}
	if schemaVersion != 16 {
		t.Fatalf("schemaVersion = %d, want 16", schemaVersion)
	}
	rows, err := st.db.Query(`PRAGMA table_info(bot_group_attachments)`)
	if err != nil {
		t.Fatal(err)
	}
	columns := make(map[string]bool)
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			t.Fatal(err)
		}
		columns[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	rows.Close()
	for _, column := range []string{
		"id", "group_id", "post_id", "name", "mime", "size", "path", "state", "created_at", "sent_at",
	} {
		if !columns[column] {
			t.Fatalf("bot_group_attachments missing column %q", column)
		}
	}
	var indexRows int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM pragma_index_list('bot_group_attachments')
WHERE name = 'bot_group_attachments_group_idx'`).Scan(&indexRows); err != nil {
		t.Fatal(err)
	}
	if indexRows != 1 {
		t.Fatalf("attachment index count = %d, want 1", indexRows)
	}
	now := time.Now().UTC()
	rec := BotGroupAttachment{
		ID: "gatt_0123456789abcdef01234567", GroupID: "grp_old", Name: "shot.png",
		Mime: "image/png", Size: 12, Path: ".icode/attachments/gatt_0123456789abcdef01234567-shot.png",
		State: "staged", CreatedAt: now,
	}
	if err := st.insertBotGroupAttachment(context.Background(), rec); err != nil {
		t.Fatal(err)
	}
	stored, err := st.getBotGroupAttachment(context.Background(), "grp_old", rec.ID)
	if err != nil || stored.Name != rec.Name || stored.Path != rec.Path || stored.State != "staged" {
		t.Fatalf("stored attachment = %+v, %v", stored, err)
	}
	// Deleting the group cascades its attachment rows.
	if _, err := st.db.Exec(`DELETE FROM bot_groups WHERE id = 'grp_old'`); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM bot_group_attachments WHERE group_id = 'grp_old'`).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 0 {
		t.Fatalf("attachments after group delete = %d", remaining)
	}
}

func TestSchemaV11AddsWorkerPlacementAndAutoCleaned(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6, schemaV7, schemaV8, schemaV9, schemaV10,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 10"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO hosts
(id, name, token_hash, token_prefix, created_at)
VALUES ('hst_old', 'old host', ?, 'hstt_old', 1)`, []byte("old-hash")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO bot_dispatches
(id, bot_host_id, bot_id, bot_chat_id, target_host_id, repo_id, worktree_id, title, prompt,
 status, created_at, updated_at, ended_at)
VALUES ('wrk_old', 'hst_old', 'bot_1', 'ses_home', 'hst_old', 'repo_1', 'wt_1', 'Old', 'Work.',
 'completed', 1, 1, 1)`); err != nil {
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
	columns := make(map[string]struct {
		notNull      int
		defaultValue sql.NullString
	})
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			t.Fatal(err)
		}
		columns[name] = struct {
			notNull      int
			defaultValue sql.NullString
		}{notNull, defaultValue}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	rows.Close()
	placement, ok := columns["placement"]
	if !ok || placement.notNull != 1 || !placement.defaultValue.Valid ||
		placement.defaultValue.String != "'new'" && placement.defaultValue.String != "new" {
		t.Fatalf("placement column = %+v, ok=%v", placement, ok)
	}
	autoCleaned, ok := columns["auto_cleaned"]
	if !ok || autoCleaned.notNull != 1 || !autoCleaned.defaultValue.Valid || autoCleaned.defaultValue.String != "0" {
		t.Fatalf("auto_cleaned column = %+v, ok=%v", autoCleaned, ok)
	}
	rec, err := st.getBotDispatch(context.Background(), "wrk_old")
	if err != nil {
		t.Fatal(err)
	}
	if rec.Placement != workerPlacementNew || rec.AutoCleaned {
		t.Fatalf("migrated dispatch = %+v", rec)
	}
	cleaned, err := st.markBotDispatchAutoCleaned(context.Background(), "wrk_old", time.Now().UTC())
	if err != nil || !cleaned {
		t.Fatalf("mark auto cleaned = %v, %v", cleaned, err)
	}
	rec, err = st.getBotDispatch(context.Background(), "wrk_old")
	if err != nil || rec.CleanedAt == nil || !rec.AutoCleaned {
		t.Fatalf("auto-cleaned dispatch = %+v, %v", rec, err)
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

func TestSchemaV13AddsMemberAvatarIdentityWithoutRewritingRows(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 12"); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO hosts (id, name, token_hash, token_prefix, created_at)
		 VALUES ('hst_old', 'old host', x'00', 'hstt_old', 1)`,
		`INSERT INTO bot_groups (id, host_id, name, folder, workspace_path, stopped, created_at, updated_at)
		 VALUES ('grp_old', 'hst_old', 'Old room', 'group-old', '/data/group-old', 0, 1, 1)`,
		`INSERT INTO bot_group_members
		   (id, group_id, bot_host_id, bot_id, name, role, avatar_shape, avatar_color, session_id, joined_at)
		 VALUES ('gmem_old', 'grp_old', 'hst_old', 'bot_nova', 'Nova', 'Chief of Staff', 'bloom', 'rose', '', 1)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v12: %v", err)
		}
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
	ctx := context.Background()
	members, err := st.listBotGroupMembers(ctx, "grp_old", false)
	if err != nil || len(members) != 1 {
		t.Fatalf("members = %+v, %v", members, err)
	}
	old := members[0]
	if old.Name != "Nova" || old.AvatarShape != "bloom" || old.AvatarColor != "rose" {
		t.Fatalf("legacy member rewritten: %+v", old)
	}
	if old.AvatarSprite != "" || old.AvatarAccent != "" {
		t.Fatalf("legacy member should start with empty sprite/accent: %+v", old)
	}
	fresh := BotGroupMember{
		ID: "gmem_new", GroupID: "grp_old", BotHostID: "hst_old", BotID: "bot_atlas",
		Name: "Atlas", Role: "Lead", AvatarShape: "hex", AvatarColor: "cobalt",
		AvatarSprite: "brace", AvatarAccent: "slate", JoinedAt: time.Unix(2, 0).UTC(),
	}
	if err := st.insertBotGroupMember(ctx, fresh); err != nil {
		t.Fatalf("insert member with avatar identity: %v", err)
	}
	got, err := st.getBotGroupMember(ctx, "gmem_new")
	if err != nil {
		t.Fatal(err)
	}
	if got.AvatarSprite != "brace" || got.AvatarAccent != "slate" {
		t.Fatalf("stored avatar identity = %q/%q", got.AvatarSprite, got.AvatarAccent)
	}
}

func TestSchemaV14MigratesMasterV13BotIdentityProfile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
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
		`INSERT INTO hosts (id, name, token_hash, token_prefix, created_at)
		 VALUES ('hst_old', 'old host', x'00', 'hstt_old', 1)`,
		`INSERT INTO bot_groups
		   (id, host_id, name, folder, workspace_path, stopped, created_at, updated_at)
		 VALUES ('grp_old', 'hst_old', 'Old room', 'group-old', '/data/group-old', 0, 1, 1)`,
		"PRAGMA user_version = 13",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v13: %v", err)
		}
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
	if version != schemaVersion || schemaVersion != 16 {
		t.Fatalf("user_version = %d, schemaVersion = %d, want 16", version, schemaVersion)
	}
	var protocol int
	if err := st.db.QueryRow(`SELECT protocol FROM hosts WHERE id = 'hst_old'`).Scan(&protocol); err != nil {
		t.Fatalf("existing host missing protocol: %v", err)
	}
	if protocol != 2 {
		t.Fatalf("legacy host protocol = %d, want 2", protocol)
	}
	host, err := st.hostByID(context.Background(), "hst_old")
	if err != nil {
		t.Fatal(err)
	}
	if host.Protocol != 2 {
		t.Fatalf("hostByID protocol = %d, want 2", host.Protocol)
	}
	member := BotGroupMember{
		ID: "gmem_new", GroupID: "grp_old", BotHostID: "hst_old", BotID: "bot_atlas",
		Name: "Atlas", Role: "Lead", AvatarShape: "hex", AvatarColor: "cobalt",
		AvatarSprite: "brace", AvatarAccent: "slate", JoinedAt: time.Unix(2, 0).UTC(),
	}
	if err := st.insertBotGroupMember(context.Background(), member); err != nil {
		t.Fatalf("insert member after merged migration: %v", err)
	}
	got, err := st.getBotGroupMember(context.Background(), "gmem_new")
	if err != nil {
		t.Fatal(err)
	}
	if got.AvatarSprite != "brace" || got.AvatarAccent != "slate" {
		t.Fatalf("stored avatar identity = %q/%q", got.AvatarSprite, got.AvatarAccent)
	}
}

func TestSchemaV14HealsFeatureV13ProtocolProfileWithBotIdentityColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	for _, statement := range []string{
		`ALTER TABLE hosts ADD COLUMN protocol INTEGER NOT NULL DEFAULT 2`,
		`INSERT INTO hosts (id, name, token_hash, token_prefix, protocol, created_at)
		 VALUES ('hst_feature', 'feature host', x'01', 'hstt_feature', 3, 1)`,
		`INSERT INTO bot_groups
		   (id, host_id, name, folder, workspace_path, stopped, created_at, updated_at)
		 VALUES ('grp_feature', 'hst_feature', 'Feature room', 'group-feature', '/data/group-feature', 0, 1, 1)`,
		`INSERT INTO bot_group_members
		   (id, group_id, bot_host_id, bot_id, name, role, avatar_shape, avatar_color, session_id, joined_at)
		 VALUES ('gmem_legacy', 'grp_feature', 'hst_feature', 'bot_legacy', 'Legacy', 'Member', 'bloom', 'rose', '', 1)`,
		"PRAGMA user_version = 13",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed feature v13: %v", err)
		}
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
	host, err := st.hostByID(context.Background(), "hst_feature")
	if err != nil {
		t.Fatal(err)
	}
	if host.Protocol != 3 {
		t.Fatalf("feature host protocol rewritten: %d", host.Protocol)
	}
	members, err := st.listBotGroupMembers(context.Background(), "grp_feature", false)
	if err != nil || len(members) != 1 {
		t.Fatalf("members = %+v err=%v", members, err)
	}
	if members[0].AvatarShape != "bloom" || members[0].AvatarColor != "rose" ||
		members[0].AvatarSprite != "" || members[0].AvatarAccent != "" {
		t.Fatalf("healed member = %+v", members[0])
	}
}

func TestSchemaV11V0102ProfileMigratesToV14WithBothFeatures(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{
		schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
		schemaV7, schemaV8, schemaV9, schemaV10, schemaV11,
	} {
		if _, err := db.Exec(schema); err != nil {
			t.Fatalf("exec schema: %v", err)
		}
	}
	if _, err := db.Exec(`INSERT INTO hosts (id, name, token_hash, token_prefix, created_at)
		 VALUES ('hst_v102', 'v0.102 host', x'02', 'hstt_v102', 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 11"); err != nil {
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
	host, err := st.hostByID(context.Background(), "hst_v102")
	if err != nil {
		t.Fatal(err)
	}
	if host.Protocol != 2 {
		t.Fatalf("v0.102 host protocol = %d, want 2", host.Protocol)
	}
	rows, err := st.db.Query(`PRAGMA table_info(bot_group_members)`)
	if err != nil {
		t.Fatal(err)
	}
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
	if err := rows.Close(); err != nil {
		t.Fatal(err)
	}
	if !cols["avatar_sprite"] || !cols["avatar_accent"] || !cols["stopped_through_seq"] {
		t.Fatalf("bot_group_members columns after v0.102 migration = %v", cols)
	}
}

func TestSchemaV15AddsPostAuthorAndBotAudit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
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
	if _, err := db.Exec("PRAGMA user_version = 14"); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO hosts (id, name, token_hash, token_prefix, created_at)
		 VALUES ('hst_old', 'old host', x'00', 'hstt_old', 1)`,
		`INSERT INTO bot_groups (id, host_id, name, folder, workspace_path, stopped, created_at, updated_at)
		 VALUES ('grp_old', 'hst_old', 'Old room', 'group-old', '/data/group-old', 0, 1, 1)`,
		`INSERT INTO bot_group_posts (id, group_id, seq, text, handoff_limit, created_at)
		 VALUES ('gpost_old', 'grp_old', 1, 'hello', 0, 1)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed v14: %v", err)
		}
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
	if schemaVersion != 16 {
		t.Fatalf("schemaVersion = %d, want 16", schemaVersion)
	}
	ctx := context.Background()
	old, err := st.getBotGroupPost(ctx, "gpost_old")
	if err != nil {
		t.Fatal(err)
	}
	if old.AuthorKind != "" || old.AuthorHostID != "" || old.AuthorBotID != "" || old.AuthorName != "" {
		t.Fatalf("legacy post author rewritten: %+v", old)
	}
	if err := st.insertBotAuditEntry(ctx, BotAuditEntry{
		ID: "baud_1", ActorHostID: "hst_old", ActorBotID: "bot_yancy", ActorChatID: "ses_1",
		Action: "bot.create", TargetHostID: "hst_old", TargetBotID: "bot_scout",
		DetailJSON: `{"name":"Scout"}`, CreatedAt: time.Unix(10, 0).UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	entries, err := st.listBotAuditEntries(ctx, "hst_old", "bot_yancy", 50)
	if err != nil || len(entries) != 1 || entries[0].Action != "bot.create" || entries[0].TargetBotID != "bot_scout" {
		t.Fatalf("audit entries = %+v, %v", entries, err)
	}
	targetEntries, err := st.listBotAuditEntries(ctx, "hst_old", "bot_scout", 50)
	if err != nil || len(targetEntries) != 1 || targetEntries[0].ActorBotID != "bot_yancy" {
		t.Fatalf("target audit entries = %+v, %v", targetEntries, err)
	}
}


func TestSchemaV16AddsWorkbenchLayoutTables(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.db")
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
	if _, err := db.Exec("PRAGMA user_version = 15"); err != nil {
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
	if version != 16 {
		t.Fatalf("user_version = %d, want 16", version)
	}
	for _, table := range []string{"workbench_layouts", "workbench_layout_ops"} {
		var name string
		if err := st.db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&name); err != nil {
			t.Fatalf("missing table %s: %v", table, err)
		}
	}
	ctx := context.Background()
	record, exists, err := st.getWorkbenchLayout(ctx, workbenchLayoutOwnerID)
	if err != nil || exists || record.Revision != 0 || len(record.Layout.Folders) != 0 || len(record.Layout.Root) != 0 {
		t.Fatalf("fresh layout = %+v exists=%v err=%v", record, exists, err)
	}
}
