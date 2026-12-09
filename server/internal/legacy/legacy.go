// Package legacy imports the pre-rewrite iCode profile database into the new
// host database. It reads the old database through a snapshot and only writes
// new host rows; the legacy profile is never modified.
package legacy

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// Host kinds as stored by the legacy profile database.
const (
	HostLocal = "local"
	HostWSL   = "wsl"
)

// Options configures one in-place import.
type Options struct {
	// LegacyDB is the old profile's icode.sqlite.
	LegacyDB string
	// DataDir is the host data directory (<DataDir>/host.db is created).
	DataDir string
	// HostKind selects local rows or WSL rows for Distro.
	HostKind string
	// Distro matches repos.wsl_distro for HostWSL.
	Distro string
	// Logger receives a one-line import summary and row-level warnings.
	Logger *slog.Logger
}

// Report counts what an import inserted. Rows that already existed are
// counted as Skipped, which makes a second run a no-op.
type Report struct {
	Repositories    int
	Worktrees       int
	Sessions        int
	Skipped         int
	AlreadyMigrated bool
}

// Migrate imports the matching legacy repositories, worktrees and sessions
// into <DataDir>/host.db. It is idempotent and safe to run before the host
// starts.
func Migrate(ctx context.Context, opts Options) (Report, error) {
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	if strings.TrimSpace(opts.LegacyDB) == "" {
		return Report{}, errors.New("legacy: legacy database path is required")
	}
	if strings.TrimSpace(opts.DataDir) == "" {
		return Report{}, errors.New("legacy: data directory is required")
	}
	kind := strings.ToLower(strings.TrimSpace(opts.HostKind))
	if kind == "" {
		kind = HostLocal
	}
	if kind != HostLocal && kind != HostWSL {
		return Report{}, fmt.Errorf("legacy: unsupported host kind %q", opts.HostKind)
	}
	distro := strings.TrimSpace(opts.Distro)
	if kind == HostWSL && distro == "" {
		return Report{}, errors.New("legacy: distro is required for a WSL host")
	}
	legacyPath, err := filepath.Abs(opts.LegacyDB)
	if err != nil {
		return Report{}, err
	}
	dataDir, err := filepath.Abs(opts.DataDir)
	if err != nil {
		return Report{}, err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return Report{}, err
	}
	if info, err := os.Stat(legacyPath); err != nil {
		return Report{}, fmt.Errorf("legacy: %w", err)
	} else if !info.Mode().IsRegular() {
		return Report{}, fmt.Errorf("legacy: %s is not a regular file", legacyPath)
	}

	hostDBPath := filepath.Join(dataDir, "host.db")
	markerKey := migrationKey(kind, distro)
	done, err := migrationApplied(ctx, hostDBPath, markerKey)
	if err != nil {
		return Report{}, err
	}
	if done {
		opts.Logger.Info("legacy host data already migrated", "kind", kind, "distro", distro)
		return Report{AlreadyMigrated: true}, nil
	}

	snapshotDir, err := os.MkdirTemp("", "icode-legacy-")
	if err != nil {
		return Report{}, err
	}
	defer os.RemoveAll(snapshotDir)
	snapshotPath := filepath.Join(snapshotDir, "icode.sqlite")
	if err := Snapshot(ctx, legacyPath, snapshotPath); err != nil {
		return Report{}, err
	}

	legacyDB, err := sql.Open("sqlite", snapshotPath)
	if err != nil {
		return Report{}, err
	}
	legacyDB.SetMaxOpenConns(1)
	defer legacyDB.Close()
	if _, err := legacyDB.ExecContext(ctx, "PRAGMA query_only=ON"); err != nil {
		return Report{}, err
	}
	if _, err := legacyDB.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil {
		return Report{}, err
	}

	data, err := loadLegacy(ctx, legacyDB, kind, distro)
	if err != nil {
		return Report{}, err
	}

	store, err := hostdata.Open(hostDBPath)
	if err != nil {
		return Report{}, err
	}
	defer store.Close()

	report, err := importData(ctx, store, data, opts.Logger)
	if err != nil {
		return report, err
	}
	if err := markMigrated(ctx, hostDBPath, markerKey, legacyPath); err != nil {
		return report, err
	}
	opts.Logger.Info("legacy host data imported",
		"kind", kind, "distro", distro,
		"repositories", report.Repositories,
		"worktrees", report.Worktrees,
		"sessions", report.Sessions,
		"skipped", report.Skipped)
	return report, nil
}

// Snapshot copies src (and its write-ahead log, if present) into dst and
// checkpoints the copy so dst is one self-contained database. The source is
// opened read-only, but callers should still run this while the old app is
// closed whenever possible.
func Snapshot(ctx context.Context, src, dst string) error {
	if src == "" || dst == "" {
		return errors.New("legacy: snapshot paths are required")
	}
	if filepath.Clean(src) == filepath.Clean(dst) {
		return errors.New("legacy: snapshot source and destination must differ")
	}
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("legacy: %s is not a regular file", src)
	}
	if err := copyFile(src, dst); err != nil {
		return err
	}
	if _, err := os.Stat(src + "-wal"); err == nil {
		if err := copyFile(src+"-wal", dst+"-wal"); err != nil {
			return err
		}
	}
	if _, err := os.Stat(src + "-journal"); err == nil {
		if err := copyFile(src+"-journal", dst+"-journal"); err != nil {
			return err
		}
	}
	db, err := sql.Open("sqlite", dst)
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)
	defer db.Close()
	if _, err := db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return fmt.Errorf("legacy: checkpoint snapshot: %w", err)
	}
	if err := db.Close(); err != nil {
		return err
	}
	_ = os.Remove(dst + "-wal")
	_ = os.Remove(dst + "-shm")
	_ = os.Remove(dst + "-journal")
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

type legacyRepo struct {
	ID, Path, Name, CurrentBranch, HostKind, Distro string
	AddedAt, LastOpenedAt                           int64
}

type legacyWorkspace struct {
	ID, RepoID, Path string
}

type legacyWorktree struct {
	ID, RepoID, Path, Branch, BaseRef, BaseOID string
	CreatedAt, UpdatedAt                       int64
}

type legacySession struct {
	ID, WorkspaceID, Harness, Title, State, Role string
	IncarnationID, ResumeToken                   string
	CreatedAt, LastActiveAt, LastObservedAt      int64
	ExitCode                                     sql.NullInt64
}

type legacyData struct {
	repos         []legacyRepo
	repoByID      map[string]legacyRepo
	workspaces    map[string]legacyWorkspace  // repo ID -> primary workspace
	workspaceByID map[string]legacyWorkspace  // workspace ID -> primary workspace
	worktrees     map[string][]legacyWorktree // repo ID -> managed worktrees
	sessions      []legacySession
	links         map[string]string // session ID -> worktree ID
}

func loadLegacy(ctx context.Context, db *sql.DB, kind, distro string) (*legacyData, error) {
	data := &legacyData{
		repoByID:      make(map[string]legacyRepo),
		workspaces:    make(map[string]legacyWorkspace),
		workspaceByID: make(map[string]legacyWorkspace),
		worktrees:     make(map[string][]legacyWorktree),
		links:         make(map[string]string),
	}
	rows, err := db.QueryContext(ctx, `
SELECT id, path, display_name, added_at, last_opened_at,
       COALESCE(current_branch, ''), COALESCE(host_kind, 'local'),
       COALESCE(wsl_distro, ''), removing_at
FROM repos`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var repo legacyRepo
		var removing sql.NullInt64
		if err := rows.Scan(&repo.ID, &repo.Path, &repo.Name, &repo.AddedAt, &repo.LastOpenedAt,
			&repo.CurrentBranch, &repo.HostKind, &repo.Distro, &removing); err != nil {
			rows.Close()
			return nil, err
		}
		if removing.Valid || strings.TrimSpace(repo.Path) == "" {
			continue
		}
		if kind == HostLocal {
			if !strings.EqualFold(repo.HostKind, HostLocal) {
				continue
			}
		} else {
			if !strings.EqualFold(repo.HostKind, HostWSL) || !strings.EqualFold(repo.Distro, distro) {
				continue
			}
		}
		data.repos = append(data.repos, repo)
		data.repoByID[repo.ID] = repo
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	wsRows, err := db.QueryContext(ctx, `SELECT id, repo_id, path FROM workspaces`)
	if err != nil {
		return nil, err
	}
	for wsRows.Next() {
		var ws legacyWorkspace
		if err := wsRows.Scan(&ws.ID, &ws.RepoID, &ws.Path); err != nil {
			wsRows.Close()
			return nil, err
		}
		if _, ok := data.repoByID[ws.RepoID]; ok {
			data.workspaces[ws.RepoID] = ws
			data.workspaceByID[ws.ID] = ws
		}
	}
	if err := wsRows.Close(); err != nil {
		return nil, err
	}
	if err := wsRows.Err(); err != nil {
		return nil, err
	}

	wtRows, err := db.QueryContext(ctx, `
SELECT id, repo_id, path, COALESCE(branch, ''), COALESCE(base_ref, ''),
       COALESCE(base_oid, ''), created_at, updated_at
FROM worktrees`)
	if err != nil {
		return nil, err
	}
	for wtRows.Next() {
		var wt legacyWorktree
		if err := wtRows.Scan(&wt.ID, &wt.RepoID, &wt.Path, &wt.Branch, &wt.BaseRef, &wt.BaseOID,
			&wt.CreatedAt, &wt.UpdatedAt); err != nil {
			wtRows.Close()
			return nil, err
		}
		if _, ok := data.repoByID[wt.RepoID]; ok {
			data.worktrees[wt.RepoID] = append(data.worktrees[wt.RepoID], wt)
		}
	}
	if err := wtRows.Close(); err != nil {
		return nil, err
	}
	if err := wtRows.Err(); err != nil {
		return nil, err
	}

	sessionRows, err := db.QueryContext(ctx, `
SELECT id, workspace_id, COALESCE(harness, ''), title,
       COALESCE(last_observed_state, 'unavailable'), last_observed_exit_code,
       COALESCE(last_observed_incarnation_id, ''), COALESCE(resume_token, ''),
       created_at, last_active_at, last_observed_at, COALESCE(role, 'interactive')
FROM sessions`)
	if err != nil {
		return nil, err
	}
	for sessionRows.Next() {
		var session legacySession
		if err := sessionRows.Scan(&session.ID, &session.WorkspaceID, &session.Harness, &session.Title,
			&session.State, &session.ExitCode, &session.IncarnationID, &session.ResumeToken,
			&session.CreatedAt, &session.LastActiveAt, &session.LastObservedAt, &session.Role); err != nil {
			sessionRows.Close()
			return nil, err
		}
		data.sessions = append(data.sessions, session)
	}
	if err := sessionRows.Close(); err != nil {
		return nil, err
	}
	if err := sessionRows.Err(); err != nil {
		return nil, err
	}

	if ok, err := tableExists(ctx, db, "session_worktree_links"); err != nil {
		return nil, err
	} else if ok {
		linkRows, err := db.QueryContext(ctx, `SELECT session_id, worktree_id FROM session_worktree_links`)
		if err != nil {
			return nil, err
		}
		for linkRows.Next() {
			var sessionID, worktreeID string
			if err := linkRows.Scan(&sessionID, &worktreeID); err != nil {
				linkRows.Close()
				return nil, err
			}
			data.links[sessionID] = worktreeID
		}
		if err := linkRows.Close(); err != nil {
			return nil, err
		}
		if err := linkRows.Err(); err != nil {
			return nil, err
		}
	}
	return data, nil
}

const migrationMarkerSchema = `CREATE TABLE IF NOT EXISTS legacy_migrations (
	key        TEXT PRIMARY KEY NOT NULL,
	applied_at INTEGER NOT NULL,
	source     TEXT NOT NULL
) STRICT`

func migrationKey(kind, distro string) string {
	kind = strings.ToLower(strings.TrimSpace(kind))
	if kind == HostWSL {
		return "wsl:" + strings.ToLower(strings.TrimSpace(distro))
	}
	return kind
}

func migrationApplied(ctx context.Context, dbPath, key string) (bool, error) {
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return false, err
	}
	db.SetMaxOpenConns(1)
	defer db.Close()
	if _, err := db.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil {
		return false, err
	}
	if _, err := db.ExecContext(ctx, migrationMarkerSchema); err != nil {
		return false, err
	}
	var count int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM legacy_migrations WHERE key = ?`, key).Scan(&count); err != nil {
		return false, err
	}
	return count > 0, nil
}

func markMigrated(ctx context.Context, dbPath, key, source string) error {
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)
	defer db.Close()
	if _, err := db.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, migrationMarkerSchema); err != nil {
		return err
	}
	_, err = db.ExecContext(ctx,
		`INSERT OR IGNORE INTO legacy_migrations (key, applied_at, source) VALUES (?, ?, ?)`,
		key, time.Now().UnixMilli(), source)
	return err
}

func tableExists(ctx context.Context, db *sql.DB, name string) (bool, error) {
	var count int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, name).Scan(&count); err != nil {
		return false, err
	}
	return count > 0, nil
}

func importData(ctx context.Context, store *hostdata.Store, data *legacyData, logger *slog.Logger) (Report, error) {
	report := Report{}
	repoIDMap := make(map[string]string)
	worktreeIDMap := make(map[string]string)
	primaryID := make(map[string]string)

	for _, repo := range data.repos {
		newRepoID, newPrimaryID, inserted, err := ensureRepository(ctx, store, repo, data.workspaces[repo.ID], data.worktrees[repo.ID])
		if err != nil {
			return report, fmt.Errorf("legacy: repository %s: %w", repo.ID, err)
		}
		repoIDMap[repo.ID] = newRepoID
		primaryID[repo.ID] = newPrimaryID
		if inserted {
			report.Repositories++
		} else {
			report.Skipped++
		}
	}

	for _, repo := range data.repos {
		newRepoID := repoIDMap[repo.ID]
		for _, wt := range data.worktrees[repo.ID] {
			newWorktreeID, inserted, err := ensureWorktree(ctx, store, newRepoID, wt, logger)
			if err != nil {
				return report, fmt.Errorf("legacy: worktree %s: %w", wt.ID, err)
			}
			worktreeIDMap[wt.ID] = newWorktreeID
			if inserted {
				report.Worktrees++
			} else {
				report.Skipped++
			}
		}
	}

	for _, session := range data.sessions {
		if strings.EqualFold(strings.TrimSpace(session.Role), "supervisor") {
			// Supervisor/bot sessions are retired; they are not migrated.
			continue
		}
		ws, ok := data.workspaceByID[session.WorkspaceID]
		if !ok {
			continue
		}
		oldRepoID := ws.RepoID
		if _, ok := repoIDMap[oldRepoID]; !ok {
			continue
		}
		target := primaryID[oldRepoID]
		if linked := data.links[session.ID]; linked != "" {
			if mapped, ok := worktreeIDMap[linked]; ok {
				target = mapped
			}
		}
		if target == "" {
			continue
		}
		inserted, err := ensureSession(ctx, store, target, session, logger)
		if err != nil {
			return report, fmt.Errorf("legacy: session %s: %w", session.ID, err)
		}
		if inserted {
			report.Sessions++
		} else {
			report.Skipped++
		}
	}
	return report, nil
}

func ensureRepository(
	ctx context.Context,
	store *hostdata.Store,
	repo legacyRepo,
	ws legacyWorkspace,
	worktrees []legacyWorktree,
) (string, string, bool, error) {
	path := filepath.Clean(repo.Path)
	pathKey := hostdata.PathKey(path)
	existing, err := store.Repositories().GetByPathKey(ctx, pathKey)
	if err == nil {
		primary, err := primaryWorktree(ctx, store, existing.ID)
		if err != nil {
			return "", "", false, err
		}
		return existing.ID, primary.ID, false, nil
	}
	if !errors.Is(err, hostdata.ErrNotFound) {
		return "", "", false, err
	}
	if byID, err := store.Repositories().Get(ctx, repo.ID); err == nil {
		primary, err := primaryWorktree(ctx, store, byID.ID)
		if err != nil {
			return "", "", false, err
		}
		return byID.ID, primary.ID, false, nil
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return "", "", false, err
	}

	now := time.Now()
	created := millisTime(repo.AddedAt, now)
	updated := millisTime(repo.LastOpenedAt, created)
	branch := strings.TrimSpace(repo.CurrentBranch)
	if actual := checkedOutBranch(ctx, path); actual != "" {
		branch = actual
	}
	if branch == "" {
		branch = defaultBranchFromWorktrees(worktrees)
	}
	if branch == "" {
		branch = "main"
	}
	primary := hostdata.Worktree{
		ID:        primaryWorktreeID(ws.ID, repo.ID),
		RepoID:    repo.ID,
		Kind:      hostdata.WorktreeKindPrimary,
		Path:      path,
		PathKey:   pathKey,
		Branch:    branch,
		BaseRef:   branch,
		BaseOID:   resolveHead(ctx, path),
		State:     hostdata.WorktreeStateReady,
		CreatedAt: created,
		UpdatedAt: updated,
	}
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		primary.State = hostdata.WorktreeStateMissing
	}
	r := hostdata.Repository{
		ID:            repo.ID,
		Path:          path,
		PathKey:       pathKey,
		Name:          repositoryName(repo.Name, path),
		DefaultBranch: branch,
		CreatedAt:     created,
		UpdatedAt:     updated,
	}
	if err := store.WithTx(ctx, func(tx *hostdata.Tx) error {
		return tx.InsertRepoWithPrimary(ctx, r, primary)
	}); err != nil {
		return "", "", false, err
	}
	return r.ID, primary.ID, true, nil
}

func primaryWorktree(ctx context.Context, store *hostdata.Store, repoID string) (hostdata.Worktree, error) {
	worktrees, err := store.Worktrees().ListByRepo(ctx, repoID)
	if err != nil {
		return hostdata.Worktree{}, err
	}
	for _, wt := range worktrees {
		if wt.Kind == hostdata.WorktreeKindPrimary {
			return wt, nil
		}
	}
	return hostdata.Worktree{}, fmt.Errorf("repository %s has no primary worktree", repoID)
}

func ensureWorktree(ctx context.Context, store *hostdata.Store, repoID string, wt legacyWorktree, logger *slog.Logger) (string, bool, error) {
	path := filepath.Clean(wt.Path)
	pathKey := hostdata.PathKey(path)
	if existing, err := store.Worktrees().GetByPathKey(ctx, pathKey); err == nil {
		return existing.ID, false, nil
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return "", false, err
	}
	if existing, err := store.Worktrees().Get(ctx, wt.ID); err == nil {
		return existing.ID, false, nil
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return "", false, err
	}

	state := migratedWorktreeState(path)
	branch := strings.TrimSpace(wt.Branch)
	if actual := checkedOutBranch(ctx, path); actual != "" {
		branch = actual
	}
	row := hostdata.Worktree{
		ID:        wt.ID,
		RepoID:    repoID,
		Kind:      hostdata.WorktreeKindManaged,
		Path:      path,
		PathKey:   pathKey,
		Branch:    branch,
		BaseRef:   strings.TrimSpace(wt.BaseRef),
		BaseOID:   strings.TrimSpace(wt.BaseOID),
		State:     state,
		CreatedAt: millisTime(wt.CreatedAt, time.Now()),
		UpdatedAt: millisTime(wt.UpdatedAt, time.Now()),
	}
	if err := store.Worktrees().Insert(ctx, row); err != nil {
		return "", false, err
	}
	if state != hostdata.WorktreeStateReady {
		logger.Warn("legacy worktree is not ready", "worktree", wt.ID, "path", path, "state", state)
	}
	return row.ID, true, nil
}

func ensureSession(ctx context.Context, store *hostdata.Store, worktreeID string, session legacySession, logger *slog.Logger) (bool, error) {
	if _, err := store.Sessions().Get(ctx, session.ID); err == nil {
		return false, nil
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return false, err
	}
	state := migratedSessionState(session.State)
	now := time.Now()
	created := millisTime(session.CreatedAt, now)
	updated := millisTime(maxInt64(session.LastObservedAt, session.LastActiveAt), created)
	var exitCode *int
	if session.ExitCode.Valid {
		value := int(session.ExitCode.Int64)
		exitCode = &value
	}
	row := hostdata.Session{
		ID:            session.ID,
		WorktreeID:    worktreeID,
		Title:         sessionTitle(session.Title),
		Harness:       strings.TrimSpace(session.Harness),
		ProviderID:    "",
		ApprovalMode:  "default",
		State:         state,
		IncarnationID: strings.TrimSpace(session.IncarnationID),
		ExitCode:      exitCode,
		ResumeToken:   strings.TrimSpace(session.ResumeToken),
		CreatedAt:     created,
		UpdatedAt:     updated,
	}
	if row.Harness == "" {
		row.Harness = "shell"
	}
	if state.Terminal() && session.LastObservedAt > 0 {
		exited := time.UnixMilli(session.LastObservedAt)
		row.ExitedAt = &exited
	}
	if err := store.Sessions().Insert(ctx, row); err != nil {
		return false, err
	}
	if row.ProviderID == "" {
		logger.Debug("legacy session has no provider", "session", row.ID, "harness", row.Harness)
	}
	return true, nil
}

func repositoryName(name, path string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		name = filepath.Base(path)
	}
	if name == "" {
		name = "repository"
	}
	for utf8.RuneCountInString(name) > 120 {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	return name
}

func defaultBranchFromWorktrees(worktrees []legacyWorktree) string {
	for _, wt := range worktrees {
		ref := strings.TrimSpace(wt.BaseRef)
		if ref == "" {
			continue
		}
		ref = strings.TrimPrefix(ref, "refs/remotes/origin/")
		ref = strings.TrimPrefix(ref, "refs/heads/")
		if ref != "" && ref != "HEAD" {
			return ref
		}
	}
	return ""
}

func primaryWorktreeID(workspaceID, repoID string) string {
	id := strings.TrimSpace(workspaceID)
	switch {
	case strings.HasPrefix(id, "ws_"):
		return "wt_" + strings.TrimPrefix(id, "ws_")
	case id != "":
		return "wt_" + id
	default:
		return "wt_primary_" + strings.TrimPrefix(repoID, "repo_")
	}
}

func migratedWorktreeState(path string) hostdata.WorktreeState {
	info, err := os.Stat(path)
	if err != nil {
		return hostdata.WorktreeStateMissing
	}
	if !info.IsDir() {
		return hostdata.WorktreeStateInconsistent
	}
	if _, err := os.Lstat(filepath.Join(path, ".git")); err != nil {
		return hostdata.WorktreeStateInconsistent
	}
	return hostdata.WorktreeStateReady
}

func migratedSessionState(state string) hostdata.SessionState {
	switch strings.ToLower(strings.TrimSpace(state)) {
	case "exited":
		return hostdata.SessionStateExited
	case "failed":
		return hostdata.SessionStateFailed
	case "starting", "live":
		// The legacy host process is gone by the time the new host starts.
		return hostdata.SessionStateUnavailable
	default:
		return hostdata.SessionStateUnavailable
	}
}

func sessionTitle(title string) string {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "Session"
	}
	for utf8.RuneCountInString(title) > 200 {
		_, size := utf8.DecodeLastRuneInString(title)
		title = title[:len(title)-size]
	}
	return title
}

// checkedOutBranch returns the branch the checkout is actually on. A detached
// HEAD returns "" so the stored branch is kept and the reconcile reports the
// mismatch honestly.
func checkedOutBranch(ctx context.Context, path string) string {
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(callCtx, "git", "-C", path, "rev-parse", "--abbrev-ref", "HEAD").Output()
	if err != nil {
		return ""
	}
	branch := strings.TrimSpace(string(out))
	if branch == "" || branch == "HEAD" {
		return ""
	}
	return branch
}

func resolveHead(ctx context.Context, path string) string {
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(callCtx, "git", "-C", path, "rev-parse", "HEAD").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func millisTime(value int64, fallback time.Time) time.Time {
	if value <= 0 {
		return fallback
	}
	return time.UnixMilli(value)
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
