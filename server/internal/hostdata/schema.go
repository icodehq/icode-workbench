package hostdata

const schemaVersion = 3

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
