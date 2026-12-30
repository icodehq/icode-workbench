package hostdata

const schemaVersion = 18

const schemaV1 = `
CREATE TABLE repositories (
  id             TEXT PRIMARY KEY NOT NULL,
  path           TEXT NOT NULL,
  path_key       TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  default_branch TEXT NOT NULL CHECK (length(default_branch) > 0),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
) STRICT;

CREATE TABLE worktrees (
  id           TEXT PRIMARY KEY NOT NULL,
  repo_id      TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
  kind         TEXT NOT NULL CHECK (kind IN ('primary','managed')),
  path         TEXT NOT NULL,
  path_key     TEXT NOT NULL UNIQUE,
  branch       TEXT NOT NULL DEFAULT '',
  base_ref     TEXT NOT NULL,
  base_oid     TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN
                 ('creating','ready','removing','missing','inconsistent')),
  state_detail TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX worktrees_primary_per_repo_idx
  ON worktrees(repo_id) WHERE kind = 'primary';
CREATE UNIQUE INDEX worktrees_branch_per_repo_idx
  ON worktrees(repo_id, branch) WHERE branch <> '';
CREATE INDEX worktrees_repo_idx ON worktrees(repo_id);
CREATE INDEX worktrees_state_idx ON worktrees(state);

CREATE TABLE sessions (
  id             TEXT PRIMARY KEY NOT NULL,
  worktree_id    TEXT NOT NULL REFERENCES worktrees(id) ON DELETE RESTRICT,
  title          TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  harness        TEXT NOT NULL,
  provider_id    TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN
                    ('starting','live','exited','failed','unavailable')),
  incarnation_id TEXT,
  exit_code      INTEGER,
  exit_requested INTEGER NOT NULL DEFAULT 0 CHECK (exit_requested IN (0,1)),
  error_code     TEXT,
  error_message  TEXT,
  resume_token   TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  started_at     INTEGER,
  exited_at      INTEGER
) STRICT;

CREATE INDEX sessions_worktree_idx ON sessions(worktree_id, created_at, id);
CREATE INDEX sessions_state_idx ON sessions(state);
CREATE UNIQUE INDEX sessions_incarnation_idx
  ON sessions(incarnation_id) WHERE incarnation_id IS NOT NULL;
`

const schemaV2 = `
ALTER TABLE sessions
  ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'default'
  CHECK (approval_mode IN ('default','unattended'));
`

const schemaV3 = `
CREATE TABLE repo_preparations (
  repo_id        TEXT PRIMARY KEY NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  state          TEXT NOT NULL CHECK (state IN ('preparing','ready','failed')),
  phase          TEXT NOT NULL DEFAULT '',
  detail         TEXT NOT NULL DEFAULT '',
  error_code     TEXT NOT NULL DEFAULT '',
  error_message  TEXT NOT NULL DEFAULT '',
  identity_name  TEXT NOT NULL DEFAULT '',
  identity_email TEXT NOT NULL DEFAULT '',
  attempts       INTEGER NOT NULL DEFAULT 0,
  started_at     INTEGER,
  completed_at   INTEGER,
  updated_at     INTEGER NOT NULL
) STRICT;

CREATE INDEX repo_preparations_state_idx ON repo_preparations(state);
`

/*
 * Sessions store an optional provider override. NULL means the machine's own
 * CLI configuration (its login, settings and environment); a value names an
 * API provider whose credentials the host injects. The empty string is not a
 * valid state, so legacy empty strings are converted to NULL.
 */
const schemaV4 = `
CREATE TABLE sessions_v4 (
  id             TEXT PRIMARY KEY NOT NULL,
  worktree_id    TEXT NOT NULL REFERENCES worktrees(id) ON DELETE RESTRICT,
  title          TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  harness        TEXT NOT NULL,
  provider_id    TEXT CHECK (provider_id IS NULL OR length(trim(provider_id)) > 0),
  approval_mode  TEXT NOT NULL DEFAULT 'default'
                 CHECK (approval_mode IN ('default','unattended')),
  state          TEXT NOT NULL CHECK (state IN
                    ('starting','live','exited','failed','unavailable')),
  incarnation_id TEXT,
  exit_code      INTEGER,
  exit_requested INTEGER NOT NULL DEFAULT 0 CHECK (exit_requested IN (0,1)),
  error_code     TEXT,
  error_message  TEXT,
  resume_token   TEXT,
  attention_acked_at INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  started_at     INTEGER,
  exited_at      INTEGER
) STRICT;

INSERT INTO sessions_v4 (
  id, worktree_id, title, harness, provider_id, approval_mode, state,
  incarnation_id, exit_code, exit_requested, error_code, error_message,
  resume_token, created_at, updated_at, started_at, exited_at
)
SELECT id, worktree_id, title, harness, NULLIF(provider_id, ''), approval_mode, state,
       incarnation_id, exit_code, exit_requested, error_code, error_message,
       resume_token, created_at, updated_at, started_at, exited_at
FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_v4 RENAME TO sessions;

CREATE INDEX sessions_worktree_idx ON sessions(worktree_id, created_at, id);
CREATE INDEX sessions_state_idx ON sessions(state);
CREATE UNIQUE INDEX sessions_incarnation_idx
  ON sessions(incarnation_id) WHERE incarnation_id IS NOT NULL;
`

const schemaV5 = `
ALTER TABLE sessions
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'terminal'
  CHECK (kind IN ('terminal','chat'));

CREATE TABLE chat_sessions (
  session_id      TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  provider_handle TEXT,
  permission_mode TEXT NOT NULL DEFAULT 'full-access'
    CHECK (permission_mode IN ('ask','accept-edits','auto','full-access'))
) STRICT;

CREATE TABLE chat_turns (
  turn_id        TEXT PRIMARY KEY NOT NULL,
  session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  incarnation_id TEXT NOT NULL,
  state          TEXT NOT NULL,
  prompt         TEXT NOT NULL,
  stop_reason    TEXT,
  error_code     TEXT,
  error_message  TEXT,
  usage_json     TEXT,
  started_at     INTEGER NOT NULL,
  ended_at       INTEGER
) STRICT;

CREATE INDEX chat_turns_session_idx ON chat_turns(session_id, started_at, turn_id);

CREATE TABLE chat_items (
  ordinal        INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  incarnation_id TEXT NOT NULL,
  turn_id        TEXT NOT NULL,
  bridge_seq     INTEGER NOT NULL,
  item_key       TEXT NOT NULL,
  kind           TEXT NOT NULL,
  payload        TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE(incarnation_id, item_key)
) STRICT;

CREATE INDEX chat_items_session_ordinal_idx ON chat_items(session_id, ordinal);

CREATE TABLE chat_requests (
  request_id    TEXT NOT NULL,
  session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  incarnation_id TEXT NOT NULL,
  turn_id       TEXT,
  kind          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  state         TEXT NOT NULL,
  response      TEXT,
  created_at    INTEGER NOT NULL,
  resolved_at   INTEGER,
  PRIMARY KEY (session_id, incarnation_id, request_id)
) STRICT;

CREATE INDEX chat_requests_session_idx ON chat_requests(session_id, state);
`

const schemaV6 = `
ALTER TABLE chat_turns ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE chat_queue (
  queue_id   TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  text       TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  state      TEXT NOT NULL CHECK (state IN ('queued','submitted','cancelled')),
  author     TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX chat_queue_session_state_idx ON chat_queue(session_id, state, position);
CREATE UNIQUE INDEX chat_queue_position_idx ON chat_queue(session_id, position);

CREATE TABLE chat_attachments (
  attachment_id TEXT PRIMARY KEY NOT NULL,
  session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  path          TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('staged','queued','sent','deleted')),
  created_at    INTEGER NOT NULL
) STRICT;

CREATE INDEX chat_attachments_session_idx ON chat_attachments(session_id, state, created_at);
`

// schemaV7 makes the queue a paused/resumable holding area. A stop or failed
// turn pauses the queue; an accepted turn, Resume, or sending a card lifts it.
// Rows waiting from an older host start paused as "restarted" so an upgrade
// cannot flush them unexpectedly.
const schemaV7 = `
CREATE TABLE chat_queue_state (
  session_id   TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  pause_reason TEXT NOT NULL CHECK (pause_reason IN ('stopped','failed','restarted')),
  paused_at    INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO chat_queue_state (session_id, pause_reason, paused_at, updated_at)
SELECT DISTINCT session_id, 'restarted',
       CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
       CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
FROM chat_queue WHERE state = 'queued';
`

// schemaV8 scopes chat items by subagent (empty for the main conversation) so
// subagent transcripts can be stored beside the main journal without crowding
// its history pages.
const schemaV8 = `
ALTER TABLE chat_items ADD COLUMN agent_id TEXT NOT NULL DEFAULT '';

CREATE INDEX chat_items_session_agent_ordinal_idx
  ON chat_items(session_id, agent_id, ordinal);
`

// schemaV9 records an optional worktree-relative starting directory for shell
// sessions. Agent and legacy sessions default to the worktree root.
const schemaV9 = `
ALTER TABLE sessions ADD COLUMN cwd TEXT NOT NULL DEFAULT '';
`

// schemaV10 adds worktree-scoped review threads and per-file viewed markers.
// Threads keep every comment (including sent batches) so a reviewer can verify
// an agent's revision and resolve each thread instead of losing the context.
const schemaV10 = `
CREATE TABLE review_threads (
  id          TEXT PRIMARY KEY NOT NULL,
  worktree_id TEXT NOT NULL REFERENCES worktrees(id) ON DELETE CASCADE,
  file_path   TEXT NOT NULL,
  old_path    TEXT NOT NULL DEFAULT '',
  side        TEXT NOT NULL CHECK (side IN ('new','old')),
  line        INTEGER NOT NULL CHECK (line > 0),
  excerpt     TEXT NOT NULL,
  scope       TEXT NOT NULL CHECK (scope IN ('staged','unstaged','untracked','conflict')),
  resolved_at INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX review_threads_worktree_idx
  ON review_threads(worktree_id, created_at, id);

CREATE TABLE review_comments (
  id                 TEXT PRIMARY KEY NOT NULL,
  thread_id          TEXT NOT NULL REFERENCES review_threads(id) ON DELETE CASCADE,
  body               TEXT NOT NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  sent_at            INTEGER,
  sent_to_session_id TEXT NOT NULL DEFAULT '',
  sent_to_label      TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX review_comments_thread_idx
  ON review_comments(thread_id, created_at, id);

CREATE TABLE review_file_views (
  worktree_id TEXT NOT NULL REFERENCES worktrees(id) ON DELETE CASCADE,
  file_path   TEXT NOT NULL,
  diff_hash   TEXT NOT NULL,
  viewed_at   INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, file_path)
) STRICT;
`

// schemaV11 adds global Bots and lets chat sessions target a Bot workspace
// instead of a repo worktree. SQLite rebuilds sessions because worktree_id
// becomes nullable and a CHECK keeps exactly one target set.
const schemaV11 = `
CREATE TABLE bots (
  id                 TEXT PRIMARY KEY NOT NULL,
  name               TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  role               TEXT NOT NULL DEFAULT '',
  avatar_shape       TEXT NOT NULL DEFAULT 'orb',
  avatar_color       TEXT NOT NULL DEFAULT 'ink',
  harness            TEXT NOT NULL,
  provider_id        TEXT CHECK (provider_id IS NULL OR length(trim(provider_id)) > 0),
  permission_mode    TEXT NOT NULL DEFAULT 'ask'
                     CHECK (permission_mode IN ('ask','accept-edits','auto','full-access')),
  model              TEXT NOT NULL DEFAULT '',
  instructions       TEXT NOT NULL DEFAULT '',
  workspace_path     TEXT NOT NULL,
  workspace_path_key TEXT NOT NULL UNIQUE,
  workspace_managed  INTEGER NOT NULL DEFAULT 1 CHECK (workspace_managed IN (0,1)),
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions_v11 (
  id             TEXT PRIMARY KEY NOT NULL,
  worktree_id    TEXT REFERENCES worktrees(id) ON DELETE RESTRICT,
  bot_id         TEXT REFERENCES bots(id) ON DELETE RESTRICT,
  bot_home       INTEGER NOT NULL DEFAULT 0 CHECK (bot_home IN (0,1)),
  title          TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  kind           TEXT NOT NULL DEFAULT 'terminal' CHECK (kind IN ('terminal','chat')),
  harness        TEXT NOT NULL,
  provider_id    TEXT CHECK (provider_id IS NULL OR length(trim(provider_id)) > 0),
  approval_mode  TEXT NOT NULL DEFAULT 'default'
                 CHECK (approval_mode IN ('default','unattended')),
  cwd            TEXT NOT NULL DEFAULT '',
  state          TEXT NOT NULL CHECK (state IN ('starting','live','exited','failed','unavailable')),
  incarnation_id TEXT,
  exit_code      INTEGER,
  exit_requested INTEGER NOT NULL DEFAULT 0 CHECK (exit_requested IN (0,1)),
  error_code     TEXT,
  error_message  TEXT,
  resume_token   TEXT,
  attention_acked_at INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  started_at     INTEGER,
  exited_at      INTEGER,
  CHECK (
    (worktree_id IS NOT NULL AND bot_id IS NULL AND bot_home = 0) OR
    (worktree_id IS NULL AND bot_id IS NOT NULL)
  )
) STRICT;

INSERT INTO sessions_v11 (
  id, worktree_id, bot_id, bot_home, title, kind, harness, provider_id,
  approval_mode, cwd, state, incarnation_id, exit_code, exit_requested,
  error_code, error_message, resume_token, attention_acked_at,
  created_at, updated_at, started_at, exited_at
)
SELECT id, worktree_id, NULL, 0, title, kind, harness, provider_id,
       approval_mode, cwd, state, incarnation_id, exit_code, exit_requested,
       error_code, error_message, resume_token, attention_acked_at,
       created_at, updated_at, started_at, exited_at
FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_v11 RENAME TO sessions;

CREATE INDEX sessions_worktree_idx ON sessions(worktree_id, created_at, id);
CREATE INDEX sessions_state_idx ON sessions(state);
CREATE UNIQUE INDEX sessions_incarnation_idx
  ON sessions(incarnation_id) WHERE incarnation_id IS NOT NULL;
CREATE INDEX sessions_bot_idx ON sessions(bot_id, bot_home, created_at, id);
CREATE UNIQUE INDEX sessions_bot_home_idx ON sessions(bot_id) WHERE bot_home = 1;

ALTER TABLE chat_sessions ADD COLUMN model TEXT NOT NULL DEFAULT '';
`

// schemaV12 records who originated a chat turn. Ordinary prompts are untagged;
// Bot wake turns carry origin='worker' and origin_ref=<worker dispatch id>.
const schemaV12 = `
ALTER TABLE chat_turns ADD COLUMN origin TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_turns ADD COLUMN origin_ref TEXT NOT NULL DEFAULT '';
`

// schemaV13 stores the per-Bot coordinator approvals switch. Off by default:
// only the person can approve worker permissions until explicitly enabled.
const schemaV13 = `
ALTER TABLE bots ADD COLUMN coordinator_approvals INTEGER NOT NULL DEFAULT 0
  CHECK (coordinator_approvals IN (0,1));
`

// schemaV14 adds archived Bot chats. Bots are one-chat: existing side chats
// (bot_home = 0) become archived and hidden instead of being deleted. The
// one-home-chat unique index only covers active (non-archived) rows so Start
// fresh can archive the old home and create its replacement.
const schemaV14 = `
ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0
  CHECK (archived IN (0,1));

UPDATE sessions SET archived = 1 WHERE bot_id IS NOT NULL AND bot_home = 0;

DROP INDEX sessions_bot_idx;
CREATE INDEX sessions_bot_idx ON sessions(bot_id, archived, bot_home, created_at, id);

DROP INDEX sessions_bot_home_idx;
CREATE UNIQUE INDEX sessions_bot_home_idx
  ON sessions(bot_id) WHERE bot_home = 1 AND archived = 0;
`

// schemaV15 adds shared room workspaces and marks seat sessions that belong to
// a Bot group room. Seat sessions (group_id <> ”) are excluded from a Bot's
// Home chat listing but stay attached to the Bot for cleanup.
const schemaV15 = `
ALTER TABLE sessions ADD COLUMN group_id TEXT NOT NULL DEFAULT '';

DROP INDEX sessions_bot_idx;
CREATE INDEX sessions_bot_idx ON sessions(bot_id, group_id, archived, bot_home, created_at, id);
CREATE INDEX sessions_group_idx ON sessions(group_id, created_at, id);

CREATE TABLE group_workspaces (
  id                 TEXT PRIMARY KEY NOT NULL,
  name               TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  folder             TEXT NOT NULL UNIQUE,
  workspace_path     TEXT NOT NULL,
  workspace_path_key TEXT NOT NULL UNIQUE,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
) STRICT;
`

// schemaV16 adds Prompt Sprite identity fields to Bots. Existing rows keep
// empty values and resolve deterministically from avatar_shape/avatar_color,
// name and id, so the migration is additive and never rewrites old data.
const schemaV16 = `
ALTER TABLE bots ADD COLUMN avatar_sprite TEXT NOT NULL DEFAULT '';
ALTER TABLE bots ADD COLUMN avatar_accent TEXT NOT NULL DEFAULT '';
`

// schemaV17 records which session owner daemon slot owns each adopted live
// session and the last durably acknowledged event sequence. It is additive so
// previous continuity-architecture hosts can still open the database during
// rollback windows. It runs after the Bot identity columns from v16 (the
// master v0.104 schema), so v15 profiles upgrade through v16 then v17 in one
// open.
const schemaV17 = `
CREATE TABLE IF NOT EXISTS session_owner_runtime (
  session_id       TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  incarnation_id   TEXT NOT NULL,
  slot_id          TEXT NOT NULL,
  daemon_version   TEXT NOT NULL,
  daemon_protocol  INTEGER NOT NULL,
  runtime_id       TEXT NOT NULL,
  acked_seq        INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS session_owner_runtime_slot_idx ON session_owner_runtime(slot_id);
`

// schemaV18 adds the owner-granted Bot management capability, its quotas, and
// the creator lineage for supervisor-recruited Bots.
const schemaV18 = `
ALTER TABLE bots ADD COLUMN manage_bots_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (manage_bots_enabled IN (0,1));
ALTER TABLE bots ADD COLUMN manage_bots_max_sub_bots INTEGER NOT NULL DEFAULT 5
  CHECK (manage_bots_max_sub_bots BETWEEN 0 AND 20);
ALTER TABLE bots ADD COLUMN manage_bots_max_depth INTEGER NOT NULL DEFAULT 1
  CHECK (manage_bots_max_depth BETWEEN 0 AND 1);
ALTER TABLE bots ADD COLUMN created_by_host_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bots ADD COLUMN created_by_bot_id TEXT NOT NULL DEFAULT '';
`
