package legacy

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func TestMigrateWSLHost(t *testing.T) {
	root := t.TempDir()
	remote := filepath.Join(root, "remote")
	local := filepath.Join(root, "local")
	worktree := filepath.Join(root, "worktrees", "wt_managed")
	for _, dir := range []string{remote, local, worktree} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, ".git"), []byte("gitdir: /tmp/git\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	legacyDB := createLegacyDB(t, root, remote, local, worktree)
	dataDir := filepath.Join(root, "host")

	report, err := Migrate(context.Background(), Options{
		LegacyDB: legacyDB,
		DataDir:  dataDir,
		HostKind: HostWSL,
		Distro:   "Ubuntu-26.04",
	})
	if err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if report.Repositories != 1 || report.Worktrees != 1 || report.Sessions != 2 {
		t.Fatalf("report = %+v", report)
	}

	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()
	repos, err := store.Repositories().List(ctx)
	if err != nil || len(repos) != 1 {
		t.Fatalf("repositories = %+v, %v", repos, err)
	}
	if repos[0].ID != "repo_remote" || repos[0].Path != remote || repos[0].DefaultBranch != "master" {
		t.Fatalf("repository = %+v", repos[0])
	}
	worktrees, err := store.Worktrees().ListByRepo(ctx, "repo_remote")
	if err != nil || len(worktrees) != 2 {
		t.Fatalf("worktrees = %+v, %v", worktrees, err)
	}
	var primary hostdata.Worktree
	for _, wt := range worktrees {
		if wt.Kind == hostdata.WorktreeKindPrimary {
			primary = wt
		}
	}
	if primary.ID == "" || primary.Path != remote || primary.State != hostdata.WorktreeStateReady {
		t.Fatalf("primary = %+v", primary)
	}
	sessions, err := store.Sessions().ListAll(ctx)
	if err != nil || len(sessions) != 2 {
		t.Fatalf("sessions = %+v, %v", sessions, err)
	}
	byID := map[string]hostdata.Session{}
	for _, session := range sessions {
		byID[session.ID] = session
	}
	if got := byID["ses_linked"]; got.WorktreeID != "wt_managed" || got.State != hostdata.SessionStateExited {
		t.Fatalf("linked session = %+v", got)
	}
	if got := byID["ses_primary"]; got.WorktreeID != primary.ID || got.State != hostdata.SessionStateUnavailable {
		t.Fatalf("primary session = %+v", got)
	}
	if byID["ses_linked"].ResumeToken != "resume-token" {
		t.Fatalf("resume token = %q", byID["ses_linked"].ResumeToken)
	}

	legacyDBHandle, err := sql.Open("sqlite", legacyDB)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacyDBHandle.Exec(`INSERT INTO repos VALUES
		('repo_late', '/tmp/late', 'late', 1, 1, 'main', 'wsl', 'Ubuntu-26.04', NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := legacyDBHandle.Exec(`INSERT INTO workspaces VALUES ('ws_late', 'repo_late', '/tmp/late')`); err != nil {
		t.Fatal(err)
	}
	if err := legacyDBHandle.Close(); err != nil {
		t.Fatal(err)
	}

	second, err := Migrate(context.Background(), Options{
		LegacyDB: legacyDB, DataDir: dataDir, HostKind: HostWSL, Distro: "ubuntu-26.04",
	})
	if err != nil {
		t.Fatalf("second Migrate: %v", err)
	}
	if second.Repositories != 0 || second.Worktrees != 0 || second.Sessions != 0 {
		t.Fatalf("second report = %+v", second)
	}
	repos, _ = store.Repositories().List(ctx)
	if len(repos) != 1 {
		t.Fatalf("migration marker did not stop a second import: %+v", repos)
	}
}

func TestMigrateLocalHostFiltersByKind(t *testing.T) {
	root := t.TempDir()
	remote := filepath.Join(root, "remote")
	local := filepath.Join(root, "local")
	worktree := filepath.Join(root, "worktrees", "wt_managed")
	for _, dir := range []string{remote, local, worktree} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, ".git"), []byte("gitdir: /tmp/git\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	legacyDB := createLegacyDB(t, root, remote, local, worktree)
	dataDir := filepath.Join(root, "local-host")

	report, err := Migrate(context.Background(), Options{
		LegacyDB: legacyDB, DataDir: dataDir, HostKind: HostLocal,
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.Repositories != 1 || report.Worktrees != 0 || report.Sessions != 1 {
		t.Fatalf("report = %+v", report)
	}
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	repos, err := store.Repositories().List(context.Background())
	if err != nil || len(repos) != 1 || repos[0].ID != "repo_local" {
		t.Fatalf("repositories = %+v, %v", repos, err)
	}
}

func TestSnapshotIncludesWAL(t *testing.T) {
	root := t.TempDir()
	source := filepath.Join(root, "source.sqlite")
	db, err := sql.Open("sqlite", source)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`PRAGMA journal_mode=WAL`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE items (value TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO items (value) VALUES ('from-wal')`); err != nil {
		t.Fatal(err)
	}
	snapshot := filepath.Join(root, "snapshot.sqlite")
	if err := Snapshot(context.Background(), source, snapshot); err != nil {
		t.Fatal(err)
	}
	copyDB, err := sql.Open("sqlite", snapshot)
	if err != nil {
		t.Fatal(err)
	}
	defer copyDB.Close()
	var value string
	if err := copyDB.QueryRow(`SELECT value FROM items`).Scan(&value); err != nil {
		t.Fatalf("snapshot query: %v", err)
	}
	if value != "from-wal" {
		t.Fatalf("value = %q", value)
	}
}

func createLegacyDB(t *testing.T, root, remote, local, worktree string) string {
	t.Helper()
	path := filepath.Join(root, "icode.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UnixMilli()
	statements := []string{
		`CREATE TABLE repos (
			id TEXT PRIMARY KEY, path TEXT NOT NULL, display_name TEXT NOT NULL,
			added_at INTEGER NOT NULL, last_opened_at INTEGER NOT NULL,
			current_branch TEXT, host_kind TEXT NOT NULL DEFAULT 'local',
			wsl_distro TEXT NOT NULL DEFAULT '', removing_at INTEGER)`,
		`CREATE TABLE workspaces (
			id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, path TEXT NOT NULL)`,
		`CREATE TABLE worktrees (
			id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, path TEXT NOT NULL,
			branch TEXT NOT NULL, base_ref TEXT, base_oid TEXT NOT NULL,
			state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
		`CREATE TABLE sessions (
			id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, harness TEXT NOT NULL,
			title TEXT NOT NULL, created_at INTEGER NOT NULL, last_active_at INTEGER NOT NULL,
			last_observed_state TEXT NOT NULL, last_observed_exit_code INTEGER,
			last_observed_error_json TEXT, last_observed_incarnation_id TEXT,
			last_observed_at INTEGER NOT NULL, sleeping_at INTEGER, resume_token TEXT,
			role TEXT NOT NULL DEFAULT 'interactive')`,
		`CREATE TABLE session_worktree_links (
			session_id TEXT PRIMARY KEY, worktree_id TEXT NOT NULL)`,
		fmt.Sprintf(`INSERT INTO repos VALUES
			('repo_remote', %s, 'remote', %d, %d, 'master', 'wsl', 'Ubuntu-26.04', NULL),
			('repo_local', %s, 'local', %d, %d, 'main', 'local', '', NULL),
			('repo_other', %s, 'other', %d, %d, 'main', 'wsl', 'Debian', NULL)`,
			sqlPath(remote), now, now, sqlPath(local), now, now, sqlPath(filepath.Join(root, "other")), now, now),
		`INSERT INTO workspaces VALUES
			('ws_remote', 'repo_remote', ''), ('ws_local', 'repo_local', ''), ('ws_other', 'repo_other', '')`,
		fmt.Sprintf(`INSERT INTO worktrees VALUES
			('wt_managed', 'repo_remote', %s, 'icode/wt', 'master', 'abc', 'ready', %d, %d),
			('wt_other', 'repo_other', %s, 'other', 'main', 'def', 'ready', %d, %d)`,
			sqlPath(worktree), now, now, sqlPath(filepath.Join(root, "other-worktree")), now, now),
		fmt.Sprintf(`INSERT INTO sessions VALUES
			('ses_linked', 'ws_remote', 'claude', 'linked', %d, %d, 'exited', 0, NULL, 'inc', %d, NULL, 'resume-token', 'interactive'),
			('ses_primary', 'ws_remote', 'claude', 'primary', %d, %d, 'unavailable', NULL, NULL, 'inc2', %d, NULL, 'token2', 'interactive'),
			('ses_local', 'ws_local', 'claude', 'local', %d, %d, 'unavailable', NULL, NULL, 'inc3', %d, NULL, NULL, 'interactive'),
			('ses_other', 'ws_other', 'claude', 'other', %d, %d, 'unavailable', NULL, NULL, 'inc4', %d, NULL, NULL, 'interactive')`,
			now, now, now, now, now, now, now, now, now, now, now, now),
		`INSERT INTO session_worktree_links VALUES ('ses_linked', 'wt_managed')`,
	}
	for _, statement := range statements {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("exec %s: %v", statement, err)
		}
	}
	return path
}

func sqlPath(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}
