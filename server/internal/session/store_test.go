package session

import (
	"context"
	"path/filepath"
	"testing"
)

func testRecord() record {
	return record{
		ID: "ses_0123456789abcdef0123456789abcdef", RepoID: "repo_test",
		RepoPath: "/tmp/repo", ProviderID: "prv_test", Harness: "claude",
		WorktreeID:   "wt_0123456789abcdef0123456789abcdef",
		WorktreePath: "/tmp/worktrees/repo_test/wt_0123456789abcdef0123456789abcdef",
		Branch:       "icode/ses_0123456789abcdef0123456789abcdef",
		BaseOID:      "0123456789012345678901234567890123456789",
		State:        StateStarting, IncarnationID: "inc_0123456789abcdef0123456789abcdef",
		CreatedAt: 1, UpdatedAt: 1,
	}
}

func TestStoreLifecycle(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "sessions.db")
	st, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	rec := testRecord()
	if err := st.insert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	got, err := st.get(ctx, rec.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != rec.ID || got.State != StateStarting || got.IncarnationID != rec.IncarnationID {
		t.Fatalf("record = %+v", got)
	}
	if ok, err := st.markLive(ctx, rec.ID, rec.IncarnationID, 2); err != nil || !ok {
		t.Fatalf("markLive = %v, %v", ok, err)
	}
	ok, err := st.markTerminal(ctx, rec.ID, rec.IncarnationID, StateFailed, nil, true, &SessionError{Code: "boom", Message: "bad"}, 3)
	if err != nil || !ok {
		t.Fatalf("markTerminal = %v, %v", ok, err)
	}
	got, err = st.get(ctx, rec.ID)
	if err != nil || got.State != StateFailed || !got.ExitRequested || got.Error == nil || got.Error.Code != "boom" {
		t.Fatalf("terminal = %+v, %v", got, err)
	}
	newInc := "inc_ffffffffffffffffffffffffffffffff"
	if ok, err := st.markStarting(ctx, rec.ID, newInc, 4); err != nil || !ok {
		t.Fatalf("markStarting = %v, %v", ok, err)
	}
	if err := st.setResumeToken(ctx, rec.ID, "resume-token", 5); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	got, err = st.get(ctx, rec.ID)
	if err != nil || got.IncarnationID != newInc || got.ResumeToken != "resume-token" {
		t.Fatalf("reopened = %+v, %v", got, err)
	}
	if err := st.recoverActive(ctx, 6); err != nil {
		t.Fatal(err)
	}
	got, err = st.get(ctx, rec.ID)
	if err != nil || got.State != StateUnavailable || got.IncarnationID != "" {
		t.Fatalf("recovered = %+v, %v", got, err)
	}
}

func TestStoreRejectsNewerSchema(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "sessions.db")
	st, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx, "PRAGMA user_version = 99"); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	if _, err := openStore(path); err == nil {
		t.Fatal("newer schema accepted")
	}
}
