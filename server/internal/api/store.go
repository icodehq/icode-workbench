package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

const schemaVersion = 16

const schemaV1 = `
CREATE TABLE hosts (
  id                TEXT PRIMARY KEY NOT NULL,
  name              TEXT NOT NULL,
  token_hash        BLOB NOT NULL UNIQUE,
  token_prefix      TEXT NOT NULL,
  platform          TEXT NOT NULL DEFAULT '',
  arch              TEXT NOT NULL DEFAULT '',
  agent_version     TEXT NOT NULL DEFAULT '',
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  created_at        INTEGER NOT NULL,
  last_seen_at      INTEGER,
  revoked_at        INTEGER
) STRICT;

CREATE TABLE enrollment_tokens (
  id           TEXT PRIMARY KEY NOT NULL,
  token_hash   BLOB NOT NULL UNIQUE,
  label        TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  used_at      INTEGER,
  used_host_id TEXT REFERENCES hosts(id)
) STRICT;

CREATE TABLE providers (
  id                TEXT PRIMARY KEY NOT NULL,
  harness           TEXT NOT NULL,
  name              TEXT NOT NULL,
  config_nonce      BLOB NOT NULL,
  config_ciphertext BLOB NOT NULL,
  key_version       INTEGER NOT NULL,
  key_id            TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
) STRICT;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY NOT NULL,
  value BLOB NOT NULL
) STRICT;
`

const schemaV2 = `
CREATE TABLE users (
  id                   TEXT PRIMARY KEY NOT NULL,
  name                 TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  username             TEXT NOT NULL UNIQUE,
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('admin','member')),
  status               TEXT NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active','disabled')),
  must_change_password INTEGER NOT NULL DEFAULT 0
                       CHECK (must_change_password IN (0,1)),
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  last_login_at        INTEGER
) STRICT;

CREATE TABLE auth_sessions (
  id           TEXT PRIMARY KEY NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   BLOB NOT NULL UNIQUE,
  csrf_hash    BLOB NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
) STRICT;

CREATE INDEX auth_sessions_user_id ON auth_sessions(user_id);
CREATE INDEX auth_sessions_expires_at ON auth_sessions(expires_at);
`

const schemaV3 = `
CREATE TABLE mobile_devices (
  id           TEXT PRIMARY KEY NOT NULL,
  name         TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  platform     TEXT NOT NULL DEFAULT '',
  app_version  TEXT NOT NULL DEFAULT '',
  public_key   BLOB NOT NULL,
  token_hash   BLOB NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at   INTEGER
) STRICT;

CREATE INDEX mobile_devices_revoked_at ON mobile_devices(revoked_at);
`

const schemaV4 = `
CREATE TABLE bot_cli_tokens (
  id         TEXT PRIMARY KEY NOT NULL,
  host_id    TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  bot_id     TEXT NOT NULL,
  chat_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT;

CREATE INDEX bot_cli_tokens_chat_idx ON bot_cli_tokens(host_id, bot_id, chat_id, revoked_at);

CREATE TABLE bot_dispatches (
  id              TEXT PRIMARY KEY NOT NULL,
  bot_host_id     TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  bot_id          TEXT NOT NULL,
  bot_chat_id     TEXT NOT NULL,
  target_host_id  TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  repo_id         TEXT NOT NULL,
  repo_name       TEXT NOT NULL DEFAULT '',
  worktree_id     TEXT NOT NULL DEFAULT '',
  worktree_path   TEXT NOT NULL DEFAULT '',
  branch          TEXT NOT NULL DEFAULT '',
  session_id      TEXT NOT NULL DEFAULT '',
  turn_id         TEXT NOT NULL DEFAULT '',
  title           TEXT NOT NULL,
  prompt          TEXT NOT NULL,
  harness         TEXT NOT NULL DEFAULT '',
  provider_id     TEXT NOT NULL DEFAULT '',
  permission_mode TEXT NOT NULL DEFAULT '',
  model           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL CHECK (status IN ('starting','running','waiting','completed','failed','stopped')),
  report          TEXT NOT NULL DEFAULT '',
  error           TEXT NOT NULL DEFAULT '',
  wait_reason     TEXT NOT NULL DEFAULT '',
  wait_notified   INTEGER NOT NULL DEFAULT 0 CHECK (wait_notified IN (0,1)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  ended_at        INTEGER
) STRICT;

CREATE INDEX bot_dispatches_bot_idx ON bot_dispatches(bot_host_id, bot_id, created_at DESC, id DESC);
CREATE INDEX bot_dispatches_status_idx ON bot_dispatches(status);

CREATE TABLE bot_mail (
  id            TEXT PRIMARY KEY NOT NULL,
  dispatch_id   TEXT NOT NULL REFERENCES bot_dispatches(id) ON DELETE CASCADE,
  bot_host_id   TEXT NOT NULL,
  bot_id        TEXT NOT NULL,
  chat_id       TEXT NOT NULL,
  kind          TEXT NOT NULL,
  body          TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('pending','delivered','dropped')),
  error         TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  delivered_at  INTEGER,
  wake_turn_id  TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX bot_mail_pending_idx ON bot_mail(state, created_at, id);
CREATE INDEX bot_mail_dispatch_idx ON bot_mail(dispatch_id, state);
`

const schemaV5 = `
ALTER TABLE bot_dispatches ADD COLUMN pending_request TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_dispatches ADD COLUMN files_changed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_dispatches ADD COLUMN additions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_dispatches ADD COLUMN deletions INTEGER NOT NULL DEFAULT 0;

CREATE TABLE bot_worker_receipts (
  dispatch_id       TEXT NOT NULL REFERENCES bot_dispatches(id) ON DELETE CASCADE,
  request_id        TEXT NOT NULL,
  target_host_id    TEXT NOT NULL,
  target_session_id TEXT NOT NULL,
  payload           TEXT NOT NULL,
  state             TEXT NOT NULL CHECK (state IN ('pending','delivered','dropped')),
  error             TEXT NOT NULL DEFAULT '',
  created_at        INTEGER NOT NULL,
  delivered_at      INTEGER,
  PRIMARY KEY (dispatch_id, request_id, target_session_id)
) STRICT;

CREATE INDEX bot_worker_receipts_pending_idx ON bot_worker_receipts(state, created_at, dispatch_id);
`

const schemaV6 = `
ALTER TABLE bot_dispatches ADD COLUMN cleaned_at INTEGER NOT NULL DEFAULT 0;
`

const schemaV7 = `
CREATE TABLE bot_groups (
  id              TEXT PRIMARY KEY NOT NULL,
  host_id         TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  folder          TEXT NOT NULL,
  workspace_path  TEXT NOT NULL DEFAULT '',
  stopped         INTEGER NOT NULL DEFAULT 0 CHECK (stopped IN (0,1)),
  stopped_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
) STRICT;
CREATE INDEX bot_groups_host_idx ON bot_groups(host_id, created_at, id);

CREATE TABLE bot_group_members (
  id             TEXT PRIMARY KEY NOT NULL,
  group_id       TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  bot_host_id    TEXT NOT NULL,
  bot_id         TEXT NOT NULL,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT '',
  avatar_shape   TEXT NOT NULL DEFAULT 'orb',
  avatar_color   TEXT NOT NULL DEFAULT 'ink',
  session_id     TEXT NOT NULL DEFAULT '',
  joined_at      INTEGER NOT NULL,
  removed_at     INTEGER
) STRICT;
CREATE INDEX bot_group_members_group_idx ON bot_group_members(group_id, joined_at, id);
CREATE INDEX bot_group_members_bot_idx ON bot_group_members(bot_host_id, bot_id, removed_at);

CREATE TABLE bot_group_posts (
  id              TEXT PRIMARY KEY NOT NULL,
  group_id        TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  text            TEXT NOT NULL,
  handoff_limit   INTEGER NOT NULL DEFAULT 0 CHECK (handoff_limit IN (0,1)),
  created_at      INTEGER NOT NULL
) STRICT;
CREATE INDEX bot_group_posts_group_idx ON bot_group_posts(group_id, seq, id);

CREATE TABLE bot_group_turns (
  id                   TEXT PRIMARY KEY NOT NULL,
  post_id              TEXT NOT NULL REFERENCES bot_group_posts(id) ON DELETE CASCADE,
  group_id             TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  member_id            TEXT NOT NULL REFERENCES bot_group_members(id) ON DELETE CASCADE,
  parent_turn_id       TEXT NOT NULL DEFAULT '',
  depth                INTEGER NOT NULL DEFAULT 0,
  attempt              INTEGER NOT NULL DEFAULT 1,
  queue_seq            INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL CHECK (status IN
                         ('queued','waiting_host','delivering','running','waiting','completed','failed','cancelled')),
  trigger_kind         TEXT NOT NULL DEFAULT 'mention',
  host_turn_id         TEXT NOT NULL DEFAULT '',
  reply_text           TEXT NOT NULL DEFAULT '',
  error                TEXT NOT NULL DEFAULT '',
  pending_request_json TEXT NOT NULL DEFAULT '',
  resolved_request_id  TEXT NOT NULL DEFAULT '',
  recreate_attempts    INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL,
  started_at           INTEGER,
  ended_at             INTEGER,
  updated_at           INTEGER NOT NULL
) STRICT;
CREATE INDEX bot_group_turns_post_idx ON bot_group_turns(post_id, queue_seq, id);
CREATE INDEX bot_group_turns_group_idx ON bot_group_turns(group_id, status);
CREATE INDEX bot_group_turns_member_idx ON bot_group_turns(member_id, status);
CREATE INDEX bot_group_turns_active_idx ON bot_group_turns(status, group_id);

CREATE TABLE bot_group_receipts (
  id           TEXT PRIMARY KEY NOT NULL,
  group_id     TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  post_id      TEXT NOT NULL REFERENCES bot_group_posts(id) ON DELETE CASCADE,
  turn_id      TEXT NOT NULL REFERENCES bot_group_turns(id) ON DELETE CASCADE,
  request_id   TEXT NOT NULL,
  kind         TEXT NOT NULL,
  member_name  TEXT NOT NULL DEFAULT '',
  detail       TEXT NOT NULL DEFAULT '',
  decision     TEXT NOT NULL DEFAULT '',
  actor        TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX bot_group_receipts_request_idx ON bot_group_receipts(turn_id, request_id);
CREATE INDEX bot_group_receipts_post_idx ON bot_group_receipts(post_id, created_at, id);

CREATE TABLE bot_group_file_index (
  group_id       TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  member_id      TEXT NOT NULL REFERENCES bot_group_members(id) ON DELETE CASCADE,
  workspace_kind TEXT NOT NULL CHECK (workspace_kind IN ('group','bot')),
  host_id        TEXT NOT NULL,
  bot_id         TEXT NOT NULL,
  path           TEXT NOT NULL,
  change         TEXT NOT NULL DEFAULT 'created',
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (group_id, member_id, path)
) STRICT;
CREATE INDEX bot_group_file_index_group_idx ON bot_group_file_index(group_id, path);

CREATE TABLE bot_group_cleanups (
  id           TEXT PRIMARY KEY NOT NULL,
  group_id     TEXT NOT NULL,
  host_id      TEXT NOT NULL,
  bot_id       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('workspace','seat')),
  folder       TEXT NOT NULL DEFAULT '',
  members_json TEXT NOT NULL DEFAULT '[]',
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX bot_group_cleanups_host_idx ON bot_group_cleanups(host_id, created_at, id);
`

// schemaV8 adds the room's default reply mode. Existing rows get an empty
// string, which decodes as "only when mentioned" so migrated rooms never wake
// a bot unexpectedly.
const schemaV8 = `
ALTER TABLE bot_groups ADD COLUMN reply_mode TEXT NOT NULL DEFAULT '';
`

// schemaV9 stages pasted images for group posts before they are sent. Rows
// point at files inside the room's shared workspace on the room host.
const schemaV9 = `
CREATE TABLE bot_group_attachments (
  id         TEXT PRIMARY KEY NOT NULL,
  group_id   TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  post_id    TEXT NOT NULL DEFAULT '',
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  path       TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('staged','sent')),
  created_at INTEGER NOT NULL,
  sent_at    INTEGER
) STRICT;
CREATE INDEX bot_group_attachments_group_idx ON bot_group_attachments(group_id, state);
`

// schemaV10 links room turns to the repository workers they start. A worker
// report wakes the member in its room post instead of disappearing into the
// member's private seat session, and the turn snapshot carries the worker card.
const schemaV10 = `
ALTER TABLE bot_group_turns ADD COLUMN dispatch_id TEXT NOT NULL DEFAULT '';

CREATE TABLE bot_group_worker_links (
  dispatch_id TEXT PRIMARY KEY NOT NULL REFERENCES bot_dispatches(id) ON DELETE CASCADE,
  group_id    TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
  post_id     TEXT NOT NULL REFERENCES bot_group_posts(id) ON DELETE CASCADE,
  turn_id     TEXT NOT NULL REFERENCES bot_group_turns(id) ON DELETE CASCADE,
  member_id   TEXT NOT NULL REFERENCES bot_group_members(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX bot_group_worker_links_group_idx
  ON bot_group_worker_links(group_id, post_id, created_at, dispatch_id);
CREATE INDEX bot_group_worker_links_turn_idx ON bot_group_worker_links(turn_id);
`

// schemaV11 records how a worker was placed (a new worktree or an existing
// managed worktree) and whether cleanup was automatic. Existing rows were all
// created in new worktrees, so the default is accurate for them.
const schemaV11 = `
ALTER TABLE bot_dispatches ADD COLUMN placement TEXT NOT NULL DEFAULT 'new';
ALTER TABLE bot_dispatches ADD COLUMN auto_cleaned INTEGER NOT NULL DEFAULT 0 CHECK (auto_cleaned IN (0,1));
`

// schemaV12 stores the Group Chat contract on the coordinator DB: group
// revision for optimistic updates, per-member Stop cutoff, compact command
// posts, and the seat-session binding plus frozen journal snapshot on turns.
const schemaV12 = `
ALTER TABLE bot_groups ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bot_group_members ADD COLUMN stopped_through_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_group_posts ADD COLUMN command_json TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_turns ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_turns ADD COLUMN outcome TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_turns ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_group_turns ADD COLUMN frozen_json TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_turns ADD COLUMN queue_text TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_turns ADD COLUMN steered_into_turn_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_turns ADD COLUMN queue_removed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_group_turns ADD COLUMN handed_off_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE bot_group_cleanups ADD COLUMN keep_history INTEGER NOT NULL DEFAULT 0;
`

// Host is one enrolled execution node.
type Host struct {
	ID               string
	Name             string
	TokenHash        []byte
	TokenPrefix      string
	Platform         string
	Arch             string
	AgentVersion     string
	CapabilitiesJSON string
	Protocol         int
	CreatedAt        int64
	LastSeenAt       *int64
	RevokedAt        *int64
}

// MobileDevice is one paired mobile companion device.
type MobileDevice struct {
	ID          string
	Name        string
	Platform    string
	AppVersion  string
	PublicKey   []byte
	TokenHash   []byte
	TokenPrefix string
	CreatedAt   int64
	LastSeenAt  *int64
	RevokedAt   *int64
}

// EnrollmentToken is one one-time host enrollment token.
type EnrollmentToken struct {
	ID         string
	TokenHash  []byte
	Label      string
	CreatedAt  int64
	ExpiresAt  int64
	UsedAt     *int64
	UsedHostID *string
}

// ProviderRecord is one encrypted provider configuration.
type ProviderRecord struct {
	ID         string
	Harness    string
	Name       string
	Nonce      []byte
	Ciphertext []byte
	KeyVersion int
	KeyID      string
	CreatedAt  int64
	UpdatedAt  int64
}

type store struct {
	db *sql.DB
}

func openStore(path string) (*store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{
		"PRAGMA busy_timeout=5000",
		"PRAGMA journal_mode=WAL",
		"PRAGMA synchronous=FULL",
		"PRAGMA foreign_keys=ON",
	} {
		if _, err := db.Exec(pragma); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	st := &store{db: db}
	if err := st.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}

func (s *store) migrate() error {
	var version int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > schemaVersion {
		return fmt.Errorf("api: database schema %d is newer than %d", version, schemaVersion)
	}
	if version == schemaVersion {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if version < 1 {
		if _, err := tx.Exec(schemaV1); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 1"); err != nil {
			return err
		}
	}
	if version < 2 {
		if _, err := tx.Exec(schemaV2); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 2"); err != nil {
			return err
		}
	}
	if version < 3 {
		if _, err := tx.Exec(schemaV3); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 3"); err != nil {
			return err
		}
	}
	if version < 4 {
		if _, err := tx.Exec(schemaV4); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 4"); err != nil {
			return err
		}
	}
	if version < 5 {
		if _, err := tx.Exec(schemaV5); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 5"); err != nil {
			return err
		}
	}
	if version < 6 {
		if _, err := tx.Exec(schemaV6); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 6"); err != nil {
			return err
		}
	}
	if version < 7 {
		if _, err := tx.Exec(schemaV7); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 7"); err != nil {
			return err
		}
	}
	if version < 8 {
		if _, err := tx.Exec(schemaV8); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 8"); err != nil {
			return err
		}
	}
	if version < 9 {
		if _, err := tx.Exec(schemaV9); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 9"); err != nil {
			return err
		}
	}
	if version < 10 {
		if _, err := tx.Exec(schemaV10); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 10"); err != nil {
			return err
		}
	}
	if version < 11 {
		if _, err := tx.Exec(schemaV11); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 11"); err != nil {
			return err
		}
	}
	if version < 12 {
		if _, err := tx.Exec(schemaV12); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 12"); err != nil {
			return err
		}
	}
	if version < 13 {
		if _, err := tx.Exec(schemaV13); err != nil {
			return err
		}
		if _, err := tx.Exec("PRAGMA user_version = 13"); err != nil {
			return err
		}
	}
	if version < 14 {
		if err := migrateV14(tx); err != nil {
			return err
		}
	}
	if version < 15 {
		if err := migrateV15(tx); err != nil {
			return err
		}
	}
	if version < 16 {
		if err := migrateV16(tx); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *store) Close() error { return s.db.Close() }

func (s *store) insertHost(ctx context.Context, host Host) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO hosts
(id, name, token_hash, token_prefix, platform, arch, agent_version, capabilities_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		host.ID, host.Name, host.TokenHash, host.TokenPrefix, host.Platform,
		host.Arch, host.AgentVersion, host.CapabilitiesJSON, host.CreatedAt)
	return err
}

func (s *store) hostByTokenHash(ctx context.Context, hash []byte) (Host, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, name, token_hash, token_prefix, platform, arch,
agent_version, capabilities_json, protocol, created_at, last_seen_at, revoked_at FROM hosts WHERE token_hash = ?`, hash)
	return scanHost(row)
}

func (s *store) hostByID(ctx context.Context, id string) (Host, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, name, token_hash, token_prefix, platform, arch,
agent_version, capabilities_json, protocol, created_at, last_seen_at, revoked_at FROM hosts WHERE id = ?`, id)
	return scanHost(row)
}

func (s *store) listHosts(ctx context.Context) ([]Host, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, token_hash, token_prefix, platform, arch,
agent_version, capabilities_json, protocol, created_at, last_seen_at, revoked_at FROM hosts ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var hosts []Host
	for rows.Next() {
		host, err := scanHost(rows)
		if err != nil {
			return nil, err
		}
		hosts = append(hosts, host)
	}
	return hosts, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanHost(row rowScanner) (Host, error) {
	var host Host
	var lastSeen, revoked sql.NullInt64
	err := row.Scan(&host.ID, &host.Name, &host.TokenHash, &host.TokenPrefix,
		&host.Platform, &host.Arch, &host.AgentVersion, &host.CapabilitiesJSON,
		&host.Protocol, &host.CreatedAt, &lastSeen, &revoked)
	if err != nil {
		return Host{}, err
	}
	if lastSeen.Valid {
		host.LastSeenAt = &lastSeen.Int64
	}
	if revoked.Valid {
		host.RevokedAt = &revoked.Int64
	}
	return host, nil
}

func (s *store) updateHostHello(ctx context.Context, id, platform, arch, version, capabilities string, protocolVersion int, now int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE hosts SET platform = ?, arch = ?, agent_version = ?,
capabilities_json = ?, protocol = ?, last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`,
		platform, arch, version, capabilities, protocolVersion, now, id)
	return err
}

func (s *store) touchHost(ctx context.Context, id string, now int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE hosts SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`, now, id)
	return err
}

func (s *store) revokeHost(ctx context.Context, id string, now int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE hosts SET revoked_at = ? WHERE id = ?`, now, id)
	return err
}

func (s *store) updateHostName(ctx context.Context, id, name string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE hosts SET name = ? WHERE id = ?`, name, id)
	return err
}

func (s *store) insertEnrollmentToken(ctx context.Context, token EnrollmentToken) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO enrollment_tokens
(id, token_hash, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)`,
		token.ID, token.TokenHash, token.Label, token.CreatedAt, token.ExpiresAt)
	return err
}

func (s *store) listEnrollmentTokens(ctx context.Context) ([]EnrollmentToken, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, token_hash, label, created_at, expires_at, used_at, used_host_id
FROM enrollment_tokens ORDER BY created_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var tokens []EnrollmentToken
	for rows.Next() {
		var token EnrollmentToken
		var usedAt sql.NullInt64
		var usedHost sql.NullString
		if err := rows.Scan(&token.ID, &token.TokenHash, &token.Label, &token.CreatedAt,
			&token.ExpiresAt, &usedAt, &usedHost); err != nil {
			return nil, err
		}
		if usedAt.Valid {
			token.UsedAt = &usedAt.Int64
		}
		if usedHost.Valid {
			token.UsedHostID = &usedHost.String
		}
		tokens = append(tokens, token)
	}
	return tokens, rows.Err()
}

func (s *store) deleteEnrollmentToken(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM enrollment_tokens WHERE id = ?`, id)
	return err
}

// redeemEnrollmentToken consumes a token and inserts the host atomically.
func (s *store) redeemEnrollmentToken(ctx context.Context, hash []byte, host Host, now int64) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()

	var tokenID string
	err = tx.QueryRowContext(ctx, `SELECT id FROM enrollment_tokens
WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`, hash, now).Scan(&tokenID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO hosts
(id, name, token_hash, token_prefix, platform, arch, agent_version, capabilities_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		host.ID, host.Name, host.TokenHash, host.TokenPrefix, host.Platform,
		host.Arch, host.AgentVersion, host.CapabilitiesJSON, host.CreatedAt); err != nil {
		return false, err
	}
	result, err := tx.ExecContext(ctx, `UPDATE enrollment_tokens
SET used_at = ?, used_host_id = ? WHERE id = ? AND used_at IS NULL`, now, host.ID, tokenID)
	if err != nil {
		return false, err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	if changed == 0 {
		return false, nil
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func (s *store) insertProvider(ctx context.Context, rec ProviderRecord) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO providers
(id, harness, name, config_nonce, config_ciphertext, key_version, key_id, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.Harness, rec.Name, rec.Nonce, rec.Ciphertext, rec.KeyVersion,
		rec.KeyID, rec.CreatedAt, rec.UpdatedAt)
	return err
}

func (s *store) updateProvider(ctx context.Context, rec ProviderRecord) error {
	_, err := s.db.ExecContext(ctx, `UPDATE providers SET name = ?, config_nonce = ?,
config_ciphertext = ?, key_version = ?, key_id = ?, updated_at = ? WHERE id = ?`,
		rec.Name, rec.Nonce, rec.Ciphertext, rec.KeyVersion, rec.KeyID, rec.UpdatedAt, rec.ID)
	return err
}

func (s *store) provider(ctx context.Context, id string) (ProviderRecord, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, harness, name, config_nonce, config_ciphertext,
key_version, key_id, created_at, updated_at FROM providers WHERE id = ?`, id)
	return scanProvider(row)
}

func (s *store) providers(ctx context.Context) ([]ProviderRecord, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, harness, name, config_nonce, config_ciphertext,
key_version, key_id, created_at, updated_at FROM providers ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var records []ProviderRecord
	for rows.Next() {
		rec, err := scanProvider(rows)
		if err != nil {
			return nil, err
		}
		records = append(records, rec)
	}
	return records, rows.Err()
}

func scanProvider(row rowScanner) (ProviderRecord, error) {
	var rec ProviderRecord
	err := row.Scan(&rec.ID, &rec.Harness, &rec.Name, &rec.Nonce, &rec.Ciphertext,
		&rec.KeyVersion, &rec.KeyID, &rec.CreatedAt, &rec.UpdatedAt)
	return rec, err
}

func (s *store) deleteProvider(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM providers WHERE id = ?`, id)
	return err
}

func (s *store) providerCount(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM providers`).Scan(&count)
	return count, err
}

func (s *store) insertMobileDevice(ctx context.Context, device MobileDevice) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO mobile_devices
(id, name, platform, app_version, public_key, token_hash, token_prefix, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		device.ID, device.Name, device.Platform, device.AppVersion, device.PublicKey,
		device.TokenHash, device.TokenPrefix, device.CreatedAt)
	return err
}

func (s *store) mobileDeviceByTokenHash(ctx context.Context, hash []byte) (MobileDevice, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, name, platform, app_version, public_key,
token_hash, token_prefix, created_at, last_seen_at, revoked_at
FROM mobile_devices WHERE token_hash = ?`, hash)
	return scanMobileDevice(row)
}

func (s *store) mobileDeviceByID(ctx context.Context, id string) (MobileDevice, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, name, platform, app_version, public_key,
token_hash, token_prefix, created_at, last_seen_at, revoked_at
FROM mobile_devices WHERE id = ?`, id)
	return scanMobileDevice(row)
}

func (s *store) listMobileDevices(ctx context.Context) ([]MobileDevice, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, platform, app_version, public_key,
token_hash, token_prefix, created_at, last_seen_at, revoked_at
FROM mobile_devices ORDER BY created_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var devices []MobileDevice
	for rows.Next() {
		device, err := scanMobileDevice(rows)
		if err != nil {
			return nil, err
		}
		devices = append(devices, device)
	}
	return devices, rows.Err()
}

func (s *store) renameMobileDevice(ctx context.Context, id, name string) error {
	result, err := s.db.ExecContext(ctx, `UPDATE mobile_devices SET name = ? WHERE id = ? AND revoked_at IS NULL`, name, id)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *store) revokeMobileDevice(ctx context.Context, id string, now int64) error {
	result, err := s.db.ExecContext(ctx, `UPDATE mobile_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now, id)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *store) touchMobileDevice(ctx context.Context, id string, now int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE mobile_devices SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`, now, id)
	return err
}

func scanMobileDevice(row rowScanner) (MobileDevice, error) {
	var device MobileDevice
	var lastSeen, revoked sql.NullInt64
	err := row.Scan(&device.ID, &device.Name, &device.Platform, &device.AppVersion,
		&device.PublicKey, &device.TokenHash, &device.TokenPrefix, &device.CreatedAt,
		&lastSeen, &revoked)
	if err != nil {
		return MobileDevice{}, err
	}
	if lastSeen.Valid {
		device.LastSeenAt = &lastSeen.Int64
	}
	if revoked.Valid {
		device.RevokedAt = &revoked.Int64
	}
	return device, nil
}

func (s *store) meta(ctx context.Context, key string) ([]byte, bool, error) {
	var value []byte
	err := s.db.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = ?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return value, true, nil
}

func (s *store) setMeta(ctx context.Context, key string, value []byte) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO meta(key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

// schemaV13 adds Prompt Sprite identity fields to room member snapshots on
// top of the Group Chat contract (v12). Existing rows keep empty values and
// resolve deterministically from the legacy shape/color, member name and bot
// id, so the migration is additive and non-destructive.
const schemaV13 = `
ALTER TABLE bot_group_members ADD COLUMN avatar_sprite TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_members ADD COLUMN avatar_accent TEXT NOT NULL DEFAULT '';
`

// schemaV14 records the negotiated host protocol version for mixed-version
// capability gating (the continuity architecture's migration). It runs after
// master v0.104's v13 Bot identity member columns so v12 -> v13 -> v14 and
// master v13 -> v14 both preserve every feature.
const schemaV14 = `
ALTER TABLE hosts ADD COLUMN protocol INTEGER NOT NULL DEFAULT 2;
`

func ensureAPIStoreColumn(tx *sql.Tx, table, column, definition string) error {
	rows, err := tx.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return err
	}
	found := false
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		if name == column {
			found = true
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if found {
		return nil
	}
	_, err = tx.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, column, definition))
	return err
}

// migrateV14 adds hosts.protocol and heals a pre-release feature-branch v13
// database (which had hosts.protocol but not the master v0.104 Bot identity
// member columns) so both sides converge without duplicate version numbers.
func migrateV14(tx *sql.Tx) error {
	rows, err := tx.Query(`PRAGMA table_info(hosts)`)
	if err != nil {
		return err
	}
	hasProtocol := false
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, kind       string
			defaultValue     sql.NullString
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		if name == "protocol" {
			hasProtocol = true
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if !hasProtocol {
		if _, err := tx.Exec(schemaV14); err != nil {
			return err
		}
	}
	if err := ensureAPIStoreColumn(tx, "bot_group_members", "avatar_sprite", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := ensureAPIStoreColumn(tx, "bot_group_members", "avatar_accent", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if _, err := tx.Exec("PRAGMA user_version = 14"); err != nil {
		return err
	}
	return nil
}

// schemaV15 adds bot-authored room posts and the append-only bot management
// audit log. Existing posts keep empty author columns (owner posts unchanged).
const schemaV15 = `
ALTER TABLE bot_group_posts ADD COLUMN author_kind TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_posts ADD COLUMN author_host_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_posts ADD COLUMN author_bot_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bot_group_posts ADD COLUMN author_name TEXT NOT NULL DEFAULT '';

CREATE TABLE bot_audit_entries (
  id              TEXT PRIMARY KEY NOT NULL,
  actor_host_id   TEXT NOT NULL,
  actor_bot_id    TEXT NOT NULL,
  actor_chat_id   TEXT NOT NULL DEFAULT '',
  action          TEXT NOT NULL,
  target_host_id  TEXT NOT NULL DEFAULT '',
  target_bot_id   TEXT NOT NULL DEFAULT '',
  target_group_id TEXT NOT NULL DEFAULT '',
  detail_json     TEXT NOT NULL DEFAULT '{}',
  created_at      INTEGER NOT NULL
) STRICT;

CREATE INDEX bot_audit_actor_idx
  ON bot_audit_entries(actor_host_id, actor_bot_id, created_at DESC, id DESC);
CREATE INDEX bot_audit_target_bot_idx
  ON bot_audit_entries(target_host_id, target_bot_id, created_at DESC, id DESC);
`

// migrateV15 adds bot-authored room posts and the append-only bot management
// audit log.
func migrateV15(tx *sql.Tx) error {
	if _, err := tx.Exec(schemaV15); err != nil {
		return err
	}
	if _, err := tx.Exec("PRAGMA user_version = 15"); err != nil {
		return err
	}
	return nil
}


// schemaV16 adds the owner-scoped Workbench Bots sidebar layout and its
// idempotency ledger. The layout itself is stored as versioned JSON and never
// contains per-client folded state.
const schemaV16 = `
CREATE TABLE workbench_layouts (
  owner_id    TEXT PRIMARY KEY NOT NULL,
  layout_json TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE workbench_layout_ops (
  owner_id    TEXT NOT NULL,
  op_id       TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (owner_id, op_id)
) STRICT;
`

// migrateV16 adds the Workbench Bots sidebar layout tables.
func migrateV16(tx *sql.Tx) error {
	if _, err := tx.Exec(schemaV16); err != nil {
		return err
	}
	if _, err := tx.Exec("PRAGMA user_version = 16"); err != nil {
		return err
	}
	return nil
}
