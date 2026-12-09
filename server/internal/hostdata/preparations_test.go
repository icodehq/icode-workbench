package hostdata

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestPreparationStoreLifecycle(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	repo := Repository{
		ID: "repo_prep", Path: "/repo/prep", PathKey: PathKey("/repo/prep"),
		Name: "prep", DefaultBranch: "main", CreatedAt: now, UpdatedAt: now,
	}
	primary := Worktree{
		ID: "wt_prep", RepoID: repo.ID, Kind: WorktreeKindPrimary,
		Path: repo.Path, PathKey: repo.PathKey, Branch: "main", BaseRef: "main",
		State: WorktreeStateCreating, CreatedAt: now, UpdatedAt: now,
	}
	prep := RepositoryPreparation{
		State: PreparationPreparing, Phase: "queued",
		IdentityName: "A", IdentityEmail: "a@example.com", Attempts: 1,
	}
	if err := store.WithTx(ctx, func(tx *Tx) error {
		return tx.InsertPreparingRepo(ctx, repo, primary, prep, now)
	}); err != nil {
		t.Fatal(err)
	}

	got, err := store.Repositories().GetByPathKey(ctx, repo.PathKey)
	if err != nil {
		t.Fatal(err)
	}
	if got.Preparation == nil || got.Preparation.State != PreparationPreparing ||
		got.Preparation.Phase != "queued" || got.Preparation.IdentityName != "A" {
		t.Fatalf("preparation = %+v", got.Preparation)
	}
	ids, err := store.Preparations().ListPreparing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 1 || ids[0] != repo.ID {
		t.Fatalf("list preparing = %v", ids)
	}

	if err := store.Preparations().UpdatePhase(ctx, repo.ID, "staging", "Staging files", now); err != nil {
		t.Fatal(err)
	}
	if err := store.Preparations().UpdateIdentity(ctx, repo.ID, "B", "b@example.com", now); err != nil {
		t.Fatal(err)
	}
	got, _ = store.Repositories().Get(ctx, repo.ID)
	if got.Preparation.Phase != "staging" || got.Preparation.IdentityEmail != "b@example.com" {
		t.Fatalf("updated preparation = %+v", got.Preparation)
	}

	if changed, err := store.Preparations().RetryCAS(ctx, repo.ID, now); err != nil || changed {
		t.Fatalf("retry while preparing changed=%v err=%v", changed, err)
	}
	if err := store.Preparations().Finish(ctx, repo.ID, PreparationFailed,
		"committing", "boom", "git_commit_failed", "boom", now); err != nil {
		t.Fatal(err)
	}
	got, _ = store.Repositories().Get(ctx, repo.ID)
	if got.Preparation.State != PreparationFailed || got.Preparation.ErrorCode != "git_commit_failed" {
		t.Fatalf("failed preparation = %+v", got.Preparation)
	}
	if changed, err := store.Preparations().RetryCAS(ctx, repo.ID, now); err != nil || !changed {
		t.Fatalf("retry from failed changed=%v err=%v", changed, err)
	}
	got, _ = store.Repositories().Get(ctx, repo.ID)
	if got.Preparation.State != PreparationPreparing || got.Preparation.Attempts != 2 ||
		got.Preparation.ErrorCode != "" {
		t.Fatalf("retried preparation = %+v", got.Preparation)
	}
	if err := store.Preparations().Finish(ctx, repo.ID, PreparationReady,
		"done", "ready", "", "", now); err != nil {
		t.Fatal(err)
	}
	ids, _ = store.Preparations().ListPreparing(ctx)
	if len(ids) != 0 {
		t.Fatalf("list preparing after ready = %v", ids)
	}
}

func TestMigrateV2AddsPreparations(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schemaV1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schemaV2); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 2"); err != nil {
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
	var name string
	if err := store.db.QueryRow(
		`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'repo_preparations'`,
	).Scan(&name); err != nil {
		t.Fatalf("repo_preparations table: %v", err)
	}
}
