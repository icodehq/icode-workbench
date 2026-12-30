package hostdata

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

var testClock = time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(filepath.Join(t.TempDir(), "host.db"))
	if err != nil {
		t.Fatalf("open hostdata: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func testRepository(id string) Repository {
	return Repository{
		ID:            id,
		Path:          "/repos/" + id,
		PathKey:       "/repos/" + id,
		Name:          id,
		DefaultBranch: "main",
		CreatedAt:     testClock,
		UpdatedAt:     testClock,
	}
}

func testWorktree(id, repoID string, kind WorktreeKind, state WorktreeState) Worktree {
	return Worktree{
		ID:        id,
		RepoID:    repoID,
		Kind:      kind,
		Path:      "/worktrees/" + id,
		PathKey:   "/worktrees/" + id,
		Branch:    "icode/" + id,
		BaseRef:   "main",
		BaseOID:   "0123456789abcdef0123456789abcdef01234567",
		State:     state,
		CreatedAt: testClock,
		UpdatedAt: testClock,
	}
}

func testSession(id, worktreeID string, state SessionState) Session {
	return Session{
		ID:            id,
		WorktreeID:    worktreeID,
		Title:         "Session " + id,
		Harness:       "claude",
		ProviderID:    "prov_test",
		State:         state,
		IncarnationID: "inc_" + id,
		CreatedAt:     testClock,
		UpdatedAt:     testClock,
	}
}

func seedRepoAndPrimary(t *testing.T, store *Store) (Repository, Worktree) {
	t.Helper()
	repo := testRepository("repo_test")
	primary := testWorktree("wt_primary", repo.ID, WorktreeKindPrimary, WorktreeStateReady)
	primary.Path = repo.Path
	primary.PathKey = repo.PathKey
	primary.Branch = "main"
	if err := store.WithTx(context.Background(), func(tx *Tx) error {
		return tx.InsertRepoWithPrimary(context.Background(), repo, primary)
	}); err != nil {
		t.Fatalf("seed repository: %v", err)
	}
	return repo, primary
}

func TestOpenMigratesAndSetsPragmas(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "host.db")
	store, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if mode := info.Mode().Perm(); mode != 0o600 {
			t.Fatalf("database mode = %o, want 600", mode)
		}
	}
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
}

func TestSessionApprovalModeRoundTrip(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, primary := seedRepoAndPrimary(t, store)
	unattended := testSession("ses_unattended", primary.ID, SessionStateStarting)
	unattended.ApprovalMode = "unattended"
	if err := store.Sessions().Insert(ctx, unattended); err != nil {
		t.Fatal(err)
	}
	defaulted := testSession("ses_default", primary.ID, SessionStateStarting)
	if err := store.Sessions().Insert(ctx, defaulted); err != nil {
		t.Fatal(err)
	}
	got, err := store.Sessions().Get(ctx, unattended.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ApprovalMode != "unattended" {
		t.Fatalf("approval mode = %q", got.ApprovalMode)
	}
	gotDefault, err := store.Sessions().Get(ctx, defaulted.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotDefault.ApprovalMode != "default" {
		t.Fatalf("default approval mode = %q", gotDefault.ApprovalMode)
	}
}

func TestAcknowledgeTerminalSkipsLiveSessions(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, primary := seedRepoAndPrimary(t, store)
	ended := testSession("ses_ended", primary.ID, SessionStateExited)
	live := testSession("ses_live", primary.ID, SessionStateLive)
	for _, session := range []Session{ended, live} {
		if err := store.Sessions().Insert(ctx, session); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.Sessions().AcknowledgeTerminal(ctx, testClock); err != nil {
		t.Fatal(err)
	}
	gotEnded, err := store.Sessions().Get(ctx, ended.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotEnded.AttentionAckedAt == nil {
		t.Fatal("ended session was not acknowledged")
	}
	gotLive, err := store.Sessions().Get(ctx, live.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotLive.AttentionAckedAt != nil {
		t.Fatal("live session was acknowledged")
	}
}

func TestSessionCwdRoundTrip(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, primary := seedRepoAndPrimary(t, store)
	session := testSession("ses_cwd", primary.ID, SessionStateLive)
	session.Cwd = "src/ui"
	if err := store.Sessions().Insert(ctx, session); err != nil {
		t.Fatalf("Insert: %v", err)
	}
	got, err := store.Sessions().Get(ctx, session.ID)
	if err != nil || got.Cwd != "src/ui" {
		t.Fatalf("Get = %+v, %v", got, err)
	}
	listed, err := store.Sessions().ListByWorktree(ctx, primary.ID)
	if err != nil || len(listed) != 1 || listed[0].Cwd != "src/ui" {
		t.Fatalf("ListByWorktree = %+v, %v", listed, err)
	}
	root := testSession("ses_root", primary.ID, SessionStateLive)
	if err := store.Sessions().Insert(ctx, root); err != nil {
		t.Fatalf("Insert root: %v", err)
	}
	gotRoot, err := store.Sessions().Get(ctx, root.ID)
	if err != nil || gotRoot.Cwd != "" {
		t.Fatalf("root cwd = %+v, %v", gotRoot, err)
	}
}

func TestMigrateV3MakesProviderOptional(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{schemaV1, schemaV2, schemaV3} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	now := testClock.UnixMilli()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatalf("exec: %v", err)
		}
	}
	exec(`INSERT INTO repositories (id, path, path_key, name, default_branch, created_at, updated_at)
VALUES ('repo_test','/repos/repo_test','/repos/repo_test','repo_test','main',?,?)`, now, now)
	exec(`INSERT INTO worktrees (id, repo_id, kind, path, path_key, branch, base_ref, base_oid, state, created_at, updated_at)
VALUES ('wt_primary','repo_test','primary','/repos/repo_test','/repos/repo_test','main','main','0123456789abcdef0123456789abcdef01234567','ready',?,?)`, now, now)
	exec(`INSERT INTO sessions (id, worktree_id, title, harness, provider_id, state, created_at, updated_at)
VALUES ('ses_legacy','wt_primary','Legacy','claude','','exited',?,?)`, now, now)
	exec(`PRAGMA user_version = 3`)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	legacy, err := store.Sessions().Get(context.Background(), "ses_legacy")
	if err != nil {
		t.Fatal(err)
	}
	if legacy.ProviderID != "" {
		t.Fatalf("migrated provider = %q, want machine configuration", legacy.ProviderID)
	}
	if legacy.Cwd != "" {
		t.Fatalf("migrated cwd = %q, want worktree root", legacy.Cwd)
	}
	var raw sql.NullString
	if err := store.db.QueryRow(`SELECT provider_id FROM sessions WHERE id = 'ses_legacy'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if raw.Valid {
		t.Fatalf("stored provider_id = %q, want NULL", raw.String)
	}
	var acked sql.NullInt64
	if err := store.db.QueryRow(`SELECT attention_acked_at FROM sessions WHERE id = 'ses_legacy'`).Scan(&acked); err != nil {
		t.Fatal(err)
	}
	if acked.Valid {
		t.Fatalf("attention_acked_at = %d, want NULL", acked.Int64)
	}
	if _, err := store.db.Exec(`INSERT INTO sessions (id, worktree_id, title, harness, provider_id, state, created_at, updated_at)
VALUES ('ses_bad','wt_primary','Bad','claude','','exited',?,?)`, now, now); err == nil {
		t.Fatal("empty provider_id was accepted")
	}
}

func TestMigrateV1AddsApprovalMode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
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
	rows, err := store.db.Query("PRAGMA table_info(sessions)")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		var (
			cid       int
			name      string
			typ       string
			notnull   int
			dfltValue sql.NullString
			pk        int
		)
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dfltValue, &pk); err != nil {
			t.Fatal(err)
		}
		if name == "approval_mode" {
			found = true
		}
	}
	if !found {
		t.Fatal("approval_mode column was not added")
	}
}

func TestOpenRejectsNewerSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(fmt.Sprintf("PRAGMA user_version = %d", schemaVersion+1)); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if store != nil {
		_ = store.Close()
	}
	if !errors.Is(err, ErrSchemaNewer) {
		t.Fatalf("Open error = %v, want ErrSchemaNewer", err)
	}
}

func TestOpenRejectsSymlink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation is privileged on Windows")
	}
	dir := t.TempDir()
	target := filepath.Join(dir, "target.db")
	if err := os.WriteFile(target, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "host.db")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	store, err := Open(link)
	if store != nil {
		_ = store.Close()
	}
	if !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("Open error = %v, want ErrInvalidPath", err)
	}
}

func TestInsertRepoWithPrimary(t *testing.T) {
	store := openTestStore(t)
	repo, primary := seedRepoAndPrimary(t, store)

	gotRepo, err := store.Repositories().Get(context.Background(), repo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotRepo != repo {
		t.Fatalf("repository = %+v, want %+v", gotRepo, repo)
	}
	gotPrimary, err := store.Worktrees().Get(context.Background(), primary.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotPrimary != primary {
		t.Fatalf("primary = %+v, want %+v", gotPrimary, primary)
	}
	list, err := store.Repositories().List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ID != repo.ID {
		t.Fatalf("repositories = %+v", list)
	}
}

func TestRepoAndWorktreeConstraints(t *testing.T) {
	store := openTestStore(t)
	repo, primary := seedRepoAndPrimary(t, store)

	t.Run("duplicate primary", func(t *testing.T) {
		second := testWorktree("wt_second_primary", repo.ID, WorktreeKindPrimary, WorktreeStateReady)
		if err := store.Worktrees().Insert(context.Background(), second); !errors.Is(err, ErrConflict) {
			t.Fatalf("Insert = %v, want ErrConflict", err)
		}
	})
	t.Run("duplicate path", func(t *testing.T) {
		duplicate := testWorktree("wt_duplicate_path", repo.ID, WorktreeKindManaged, WorktreeStateReady)
		duplicate.PathKey = primary.PathKey
		if err := store.Worktrees().Insert(context.Background(), duplicate); !errors.Is(err, ErrConflict) {
			t.Fatalf("Insert = %v, want ErrConflict", err)
		}
	})
	t.Run("duplicate branch", func(t *testing.T) {
		duplicate := testWorktree("wt_duplicate_branch", repo.ID, WorktreeKindManaged, WorktreeStateReady)
		duplicate.Branch = primary.Branch
		if err := store.Worktrees().Insert(context.Background(), duplicate); !errors.Is(err, ErrConflict) {
			t.Fatalf("Insert = %v, want ErrConflict", err)
		}
	})
	t.Run("missing repo", func(t *testing.T) {
		orphan := testWorktree("wt_orphan", "repo_missing", WorktreeKindManaged, WorktreeStateCreating)
		if err := store.Worktrees().Insert(context.Background(), orphan); !errors.Is(err, ErrForeignKey) {
			t.Fatalf("Insert = %v, want ErrForeignKey", err)
		}
	})
	t.Run("duplicate repository path", func(t *testing.T) {
		duplicate := testRepository("repo_duplicate")
		duplicate.PathKey = repo.PathKey
		if err := store.Repositories().Insert(context.Background(), duplicate); !errors.Is(err, ErrConflict) {
			t.Fatalf("Insert = %v, want ErrConflict", err)
		}
	})
}

func TestWithTxRollsBack(t *testing.T) {
	store := openTestStore(t)
	wantErr := errors.New("stop")
	repo := testRepository("repo_rollback")
	primary := testWorktree("wt_rollback", repo.ID, WorktreeKindPrimary, WorktreeStateReady)
	err := store.WithTx(context.Background(), func(tx *Tx) error {
		if err := tx.InsertRepoWithPrimary(context.Background(), repo, primary); err != nil {
			return err
		}
		return wantErr
	})
	if !errors.Is(err, wantErr) {
		t.Fatalf("WithTx = %v, want %v", err, wantErr)
	}
	if _, err := store.Repositories().Get(context.Background(), repo.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("repository after rollback = %v, want ErrNotFound", err)
	}
	if _, err := store.Worktrees().Get(context.Background(), primary.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("worktree after rollback = %v, want ErrNotFound", err)
	}
}

func TestCreateSessionRequiresReadyWorktree(t *testing.T) {
	store := openTestStore(t)
	_, primary := seedRepoAndPrimary(t, store)
	ctx := context.Background()

	first := testSession("ses_one", primary.ID, SessionStateStarting)
	if err := store.WithTx(ctx, func(tx *Tx) error {
		created, err := tx.CreateSessionIfWorktreeReady(ctx, first)
		if err != nil {
			return err
		}
		if created.ID != first.ID {
			t.Fatalf("created = %+v", created)
		}
		return nil
	}); err != nil {
		t.Fatalf("create session: %v", err)
	}

	second := testSession("ses_two", primary.ID, SessionStateStarting)
	if err := store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateSessionIfWorktreeReady(ctx, second)
		return err
	}); err != nil {
		t.Fatalf("create second session: %v", err)
	}
	list, err := store.Sessions().ListByWorktree(ctx, primary.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("sessions = %d, want 2", len(list))
	}

	if err := store.Worktrees().UpdateState(ctx, primary.ID, WorktreeStateMissing, "gone", testClock); err != nil {
		t.Fatal(err)
	}
	third := testSession("ses_three", primary.ID, SessionStateStarting)
	err = store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateSessionIfWorktreeReady(ctx, third)
		return err
	})
	if !errors.Is(err, ErrWorktreeNotReady) {
		t.Fatalf("create on missing worktree = %v, want ErrWorktreeNotReady", err)
	}

	bad := testSession("ses_bad", primary.ID, SessionStateLive)
	err = store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateSessionIfWorktreeReady(ctx, bad)
		return err
	})
	if !errors.Is(err, ErrInvalidState) {
		t.Fatalf("create with live state = %v, want ErrInvalidState", err)
	}
}

func TestBeginWorktreeRemoval(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	repo, primary := seedRepoAndPrimary(t, store)
	managed := testWorktree("wt_managed", repo.ID, WorktreeKindManaged, WorktreeStateReady)
	if err := store.Worktrees().Insert(ctx, managed); err != nil {
		t.Fatal(err)
	}

	err := store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.BeginWorktreeRemoval(ctx, primary.ID, testClock)
		return err
	})
	if !errors.Is(err, ErrPrimaryWorktree) {
		t.Fatalf("remove primary = %v, want ErrPrimaryWorktree", err)
	}

	session := testSession("ses_managed", managed.ID, SessionStateStarting)
	if err := store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.CreateSessionIfWorktreeReady(ctx, session)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	err = store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.BeginWorktreeRemoval(ctx, managed.ID, testClock)
		return err
	})
	if !errors.Is(err, ErrWorktreeHasSessions) {
		t.Fatalf("remove with session = %v, want ErrWorktreeHasSessions", err)
	}

	if err := store.Sessions().Delete(ctx, session.ID); err != nil {
		t.Fatal(err)
	}
	var previous Worktree
	if err := store.WithTx(ctx, func(tx *Tx) error {
		var err error
		previous, err = tx.BeginWorktreeRemoval(ctx, managed.ID, testClock)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if previous.ID != managed.ID || previous.State != WorktreeStateReady {
		t.Fatalf("previous = %+v", previous)
	}
	got, err := store.Worktrees().Get(ctx, managed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != WorktreeStateRemoving {
		t.Fatalf("state = %q, want removing", got.State)
	}

	err = store.WithTx(ctx, func(tx *Tx) error {
		_, err := tx.BeginWorktreeRemoval(ctx, managed.ID, testClock)
		return err
	})
	if !errors.Is(err, ErrWorktreeNotReady) {
		t.Fatalf("second remove = %v, want ErrWorktreeNotReady", err)
	}
}

func TestSessionLifecycleCAS(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, primary := seedRepoAndPrimary(t, store)
	session := testSession("ses_lifecycle", primary.ID, SessionStateStarting)
	if err := store.Sessions().Insert(ctx, session); err != nil {
		t.Fatal(err)
	}

	now := testClock.Add(time.Minute)
	if ok, err := store.Sessions().MarkLive(ctx, session.ID, "wrong", now); err != nil || ok {
		t.Fatalf("MarkLive wrong incarnation = %v, %v", ok, err)
	}
	if ok, err := store.Sessions().MarkLive(ctx, session.ID, session.IncarnationID, now); err != nil || !ok {
		t.Fatalf("MarkLive = %v, %v", ok, err)
	}
	if err := store.Sessions().SetResumeToken(ctx, session.ID, "resume-1", now); err != nil {
		t.Fatal(err)
	}
	if err := store.Sessions().UpdateTitle(ctx, session.ID, "Renamed", now); err != nil {
		t.Fatal(err)
	}
	exitCode := 7
	if ok, err := store.Sessions().MarkTerminal(ctx, session.ID, session.IncarnationID,
		SessionStateFailed, &exitCode, true, &SessionError{Code: "boom", Message: "bad"}, now); err != nil || !ok {
		t.Fatalf("MarkTerminal = %v, %v", ok, err)
	}
	got, err := store.Sessions().Get(ctx, session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != SessionStateFailed || got.ResumeToken != "resume-1" ||
		got.Title != "Renamed" || got.ExitCode == nil || *got.ExitCode != 7 ||
		!got.ExitRequested || got.Error == nil || got.Error.Code != "boom" {
		t.Fatalf("session = %+v", got)
	}
	if got.StartedAt == nil || got.ExitedAt == nil {
		t.Fatalf("timestamps = %+v", got)
	}

	if _, err := store.Sessions().MarkTerminal(ctx, session.ID, "inc_other",
		SessionStateExited, nil, false, nil, now); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.Sessions().MarkStarting(ctx, session.ID, "inc_next", "resume-2", now); err != nil || !ok {
		t.Fatalf("MarkStarting = %v, %v", ok, err)
	}
	got, err = store.Sessions().Get(ctx, session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != SessionStateStarting || got.IncarnationID != "inc_next" ||
		got.ExitCode != nil || got.Error != nil || got.ExitRequested {
		t.Fatalf("restarted session = %+v", got)
	}

	if _, err := store.Sessions().MarkTerminal(ctx, session.ID, "inc_next",
		SessionStateStarting, nil, false, nil, now); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("invalid terminal state = %v, want ErrInvalidState", err)
	}
}

func TestRecoverActive(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, primary := seedRepoAndPrimary(t, store)
	live := testSession("ses_live", primary.ID, SessionStateStarting)
	live.IncarnationID = "inc_live"
	if err := store.Sessions().Insert(ctx, live); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.Sessions().MarkLive(ctx, live.ID, live.IncarnationID, testClock); err != nil || !ok {
		t.Fatal(err)
	}
	exited := testSession("ses_exited", primary.ID, SessionStateStarting)
	if err := store.Sessions().Insert(ctx, exited); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Sessions().MarkTerminal(ctx, exited.ID, exited.IncarnationID,
		SessionStateExited, nil, false, nil, testClock); err != nil {
		t.Fatal(err)
	}

	count, err := store.Sessions().RecoverActive(ctx, testClock.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("recovered = %d, want 1", count)
	}
	got, err := store.Sessions().Get(ctx, live.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != SessionStateUnavailable || got.IncarnationID != "" ||
		got.Error == nil || got.Error.Code != "host_restarted" {
		t.Fatalf("live session after recovery = %+v", got)
	}
	got, err = store.Sessions().Get(ctx, exited.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != SessionStateExited {
		t.Fatalf("exited session changed to %q", got.State)
	}
}

func TestWorktreeDeleteRestrictedBySessions(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	repo, _ := seedRepoAndPrimary(t, store)
	managed := testWorktree("wt_delete", repo.ID, WorktreeKindManaged, WorktreeStateReady)
	if err := store.Worktrees().Insert(ctx, managed); err != nil {
		t.Fatal(err)
	}
	session := testSession("ses_delete", managed.ID, SessionStateStarting)
	if err := store.Sessions().Insert(ctx, session); err != nil {
		t.Fatal(err)
	}
	if err := store.Worktrees().Delete(ctx, managed.ID); !errors.Is(err, ErrForeignKey) {
		t.Fatalf("delete worktree with session = %v, want ErrForeignKey", err)
	}
	if err := store.Sessions().Delete(ctx, session.ID); err != nil {
		t.Fatal(err)
	}
	if err := store.Worktrees().Delete(ctx, managed.ID); err != nil {
		t.Fatalf("delete worktree: %v", err)
	}
	if _, err := store.Worktrees().Get(ctx, managed.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("worktree after delete = %v, want ErrNotFound", err)
	}
}

func TestPathKeyCleansAndMakesAbsolute(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "repo")
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	key := PathKey(filepath.Join(dir, ".", "repo"))
	want := PathKey(path)
	if key != want {
		t.Fatalf("PathKey = %q, want %q", key, want)
	}
	if !filepath.IsAbs(key) {
		t.Fatalf("PathKey is not absolute: %q", key)
	}
}

func TestBackupBeforeMigrationWritesMetadata(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(filepath.Join(dir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.backupBeforeMigration(15); err != nil {
		t.Fatal(err)
	}
	backups := filepath.Join(dir, "backups")
	entries, err := os.ReadDir(backups)
	if err != nil {
		t.Fatal(err)
	}
	foundDB := false
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "host.db.pre-v") && strings.HasSuffix(entry.Name(), ".db") {
			foundDB = true
		}
	}
	if !foundDB {
		t.Fatalf("backup dir missing database: %v", entries)
	}
	var info MigrationBackupInfo
	if err := json.Unmarshal(mustReadFile(t, filepath.Join(backups, "migration.json")), &info); err != nil {
		t.Fatal(err)
	}
	if info.FromVersion != 15 || info.ToVersion != schemaVersion || info.BackupFile == "" {
		t.Fatalf("migration info = %+v", info)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
}

func mustReadFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
