package hostdata

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store is the host-local SQLite database. It is safe for concurrent use, but
// all writes are serialized by a single connection.
type Store struct {
	db   *sql.DB
	path string
}

// Open opens (and if needed creates) a host database. The path must be
// absolute. A database file that is a symlink is rejected.
func Open(path string) (*Store, error) {
	if path == "" || strings.IndexByte(path, 0) >= 0 || !filepath.IsAbs(path) {
		return nil, fmt.Errorf("%w: path must be an absolute path without NUL", ErrInvalidPath)
	}
	path = filepath.Clean(path)
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("%w: database file is a symlink", ErrInvalidPath)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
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
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	for _, pragma := range []string{
		"PRAGMA foreign_keys=ON",
		"PRAGMA busy_timeout=5000",
		"PRAGMA journal_mode=WAL",
		"PRAGMA synchronous=FULL",
	} {
		if _, err := db.Exec(pragma); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	store := &Store{db: db, path: path}
	if err := store.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

// Close releases the database connection.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// WithTx runs fn inside a transaction. fn must not retain the Tx after it
// returns. Any error rolls the transaction back.
func (s *Store) WithTx(ctx context.Context, fn func(*Tx) error) error {
	if fn == nil {
		return fmt.Errorf("hostdata: nil transaction function")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return mapSQLError(err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := fn(&Tx{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return mapSQLError(err)
	}
	return nil
}

// Repositories returns the repository store backed by the database.
func (s *Store) Repositories() RepoStore { return RepoStore{q: s.db} }

// Worktrees returns the worktree store backed by the database.
func (s *Store) Worktrees() WorktreeStore { return WorktreeStore{q: s.db} }

// Sessions returns the session store backed by the database.
func (s *Store) Sessions() SessionStore { return SessionStore{q: s.db} }

// Chat returns the chat store backed by the database.
func (s *Store) Chat() ChatStore { return ChatStore{q: s.db} }

// Bots returns the global Bot store backed by the database.
func (s *Store) Bots() BotStore { return BotStore{q: s.db} }

// Groups returns the group workspace store backed by the database.
func (s *Store) Groups() GroupWorkspaceStore { return GroupWorkspaceStore{q: s.db} }

// Preparations returns the repository preparation store backed by the database.
func (s *Store) Preparations() PreparationStore { return PreparationStore{q: s.db} }

// Review returns the worktree review-thread store backed by the database.
func (s *Store) Review() ReviewStore { return ReviewStore{q: s.db} }

func (s *Store) migrate() error {
	var version int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > schemaVersion {
		return fmt.Errorf("%w: found %d, supports %d", ErrSchemaNewer, version, schemaVersion)
	}
	if version == schemaVersion {
		return nil
	}
	if version > 0 {
		if err := s.backupBeforeMigration(version); err != nil {
			return fmt.Errorf("hostdata: pre-migration backup: %w", err)
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if version < 1 {
		if _, err := tx.Exec(schemaV1); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 1"); err != nil {
			return err
		}
	}
	if version < 2 {
		if _, err := tx.Exec(schemaV2); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 2"); err != nil {
			return err
		}
	}
	if version < 3 {
		if _, err := tx.Exec(schemaV3); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 3"); err != nil {
			return err
		}
	}
	if version < 4 {
		if _, err := tx.Exec(schemaV4); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 4"); err != nil {
			return err
		}
	}
	if version < 5 {
		if _, err := tx.Exec(schemaV5); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 5"); err != nil {
			return err
		}
	}
	if version < 6 {
		if _, err := tx.Exec(schemaV6); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 6"); err != nil {
			return err
		}
	}
	if version < 7 {
		if _, err := tx.Exec(schemaV7); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 7"); err != nil {
			return err
		}
	}
	if version < 8 {
		if _, err := tx.Exec(schemaV8); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 8"); err != nil {
			return err
		}
	}
	if version < 9 {
		if _, err := tx.Exec(schemaV9); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 9"); err != nil {
			return err
		}
	}
	if version < 10 {
		if _, err := tx.Exec(schemaV10); err != nil {
			return mapSQLError(err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 10"); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if version < 11 {
		if err := s.migrateV11(); err != nil {
			return err
		}
	}
	if version < 12 {
		if err := s.migrateV12(); err != nil {
			return err
		}
	}
	if version < 13 {
		if err := s.migrateV13(); err != nil {
			return err
		}
	}
	if version < 14 {
		if err := s.migrateV14(); err != nil {
			return err
		}
	}
	if version < 15 {
		if err := s.migrateV15(); err != nil {
			return err
		}
	}
	if version < 16 {
		if err := s.migrateV16(); err != nil {
			return err
		}
	}
	if version < 17 {
		if err := s.migrateV17(); err != nil {
			return err
		}
	}
	if version < 18 {
		return s.migrateV18()
	}
	return nil
}

// migrateV11 rebuilds sessions while chat tables reference it. SQLite cannot
// change PRAGMA foreign_keys inside a transaction, so the rebuild runs in its
// own transaction with FKs disabled before re-enabling them.
func (s *Store) migrateV11() error {
	if _, err := s.db.Exec("PRAGMA foreign_keys=OFF"); err != nil {
		return err
	}
	restore := true
	defer func() {
		if restore {
			_, _ = s.db.Exec("PRAGMA foreign_keys=ON")
		}
	}()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV11); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 11"); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if _, err := s.db.Exec("PRAGMA foreign_keys=ON"); err != nil {
		return err
	}
	restore = false
	return nil
}

// migrateV14 adds Bot chat archive state and hides pre-existing side chats.
func (s *Store) migrateV14() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV14); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 14"); err != nil {
		return err
	}
	return tx.Commit()
}

// migrateV16 adds the Prompt Sprite identity columns to Bots.
func (s *Store) migrateV16() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV16); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 16"); err != nil {
		return err
	}
	return tx.Commit()
}

// migrateV18 adds the Bot management capability, quotas, and creator lineage.
func (s *Store) migrateV18() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV18); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 18"); err != nil {
		return err
	}
	return tx.Commit()
}

// migrateV15 adds shared group workspaces and the sessions.group_id seat tag.
func (s *Store) migrateV15() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV15); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 15"); err != nil {
		return err
	}
	return tx.Commit()
}

// migrateV13 stores the per-Bot coordinator approvals switch.
func (s *Store) migrateV13() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV13); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 13"); err != nil {
		return err
	}
	return tx.Commit()
}

// migrateV12 adds chat-turn origin tags used by Bot worker reports.
func (s *Store) migrateV12() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(schemaV12); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 12"); err != nil {
		return err
	}
	return tx.Commit()
}

type dbtx interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func epochMillis(t time.Time) int64 { return t.UnixMilli() }

func timeFromMillis(value int64) time.Time { return time.UnixMilli(value).UTC() }

func nullString(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func nullInt(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullInt64(value *int64) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullTime(value *time.Time) any {
	if value == nil {
		return nil
	}
	return value.UnixMilli()
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func errorCode(value *SessionError) any {
	if value == nil {
		return nil
	}
	return value.Code
}

func errorMessage(value *SessionError) any {
	if value == nil {
		return nil
	}
	return value.Message
}

// ensureHostdataColumn adds a column if it is missing. v17 uses it so a
// pre-release feature-branch v16 profile (which had the owner table but not
// the master v0.104 Bot identity columns) still converges to the merged schema
// without skipping either feature.
func ensureHostdataColumn(tx *sql.Tx, table, column, definition string) error {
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
	return mapSQLError(err)
}

// migrateV17 adds the session owner routing and ack cursor table on top of the
// merged v16 Bot identity schema. It also ensures the Bot identity columns
// exist so an unreleased feature-branch v16 profile converges to both sides.
func (s *Store) migrateV17() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := ensureHostdataColumn(tx, "bots", "avatar_sprite", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := ensureHostdataColumn(tx, "bots", "avatar_accent", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if _, err := tx.Exec(schemaV17); err != nil {
		return mapSQLError(err)
	}
	if _, err := tx.Exec("PRAGMA user_version = 17"); err != nil {
		return err
	}
	return tx.Commit()
}

// backupBeforeMigration writes a consistent copy of the existing database
// before a schema migration. It keeps the most recent three copies.
func (s *Store) backupBeforeMigration(fromVersion int) error {
	if s.path == "" {
		return nil
	}
	if _, err := s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return err
	}
	dir := filepath.Join(filepath.Dir(s.path), "backups")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	prefix := fmt.Sprintf("host.db.pre-v%d.", schemaVersion)
	dst := filepath.Join(dir, prefix+time.Now().UTC().Format("20060102T150405.000000000")+".db")
	src, err := os.Open(s.path)
	if err != nil {
		return err
	}
	defer src.Close()
	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, src); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	entries, _ := os.ReadDir(dir)
	var backups []string
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, prefix) && strings.HasSuffix(name, ".db") {
			backups = append(backups, filepath.Join(dir, name))
		}
	}
	if len(backups) > 3 {
		sort.Strings(backups)
		for _, old := range backups[:len(backups)-3] {
			_ = os.Remove(old)
		}
	}
	_ = WriteMigrationBackupInfo(dir, MigrationBackupInfo{
		FromVersion: fromVersion, ToVersion: schemaVersion, BackupFile: filepath.Base(dst),
		CreatedAt: time.Now().UTC(),
	})
	return nil
}

// MigrationBackupInfo records the latest pre-migration backup metadata.
type MigrationBackupInfo struct {
	FromVersion int       `json:"fromVersion"`
	ToVersion   int       `json:"toVersion"`
	BackupFile  string    `json:"backupFile"`
	CreatedAt   time.Time `json:"createdAt"`
}

// WriteMigrationBackupInfo writes backups/migration.json atomically.
func WriteMigrationBackupInfo(dir string, info MigrationBackupInfo) error {
	data, err := json.MarshalIndent(info, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "migration.json.tmp")
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "migration.json"))
}
