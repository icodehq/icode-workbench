package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestBotWorkerStartInExistingWorktree(t *testing.T) {
	_, server, _, target, _, targetHostID, token := setupDispatchEnv(t)
	start := func(body map[string]any) (int, []byte) {
		t.Helper()
		return botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", body)
	}
	stopWorker := func(id string) {
		t.Helper()
		status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers/"+id+"/stop", map[string]any{})
		if status != http.StatusOK {
			t.Fatalf("stop %s: %d %s", id, status, body)
		}
	}
	base := func() map[string]any {
		return map[string]any{
			"hostId": targetHostID, "repoId": "repo_1",
			"title": "Verify login", "prompt": "Verify the login flow read-only.",
		}
	}

	body := base()
	body["worktree"] = "wt_existing"
	status, data := start(body)
	if status != http.StatusOK {
		t.Fatalf("start existing: %d %s", status, data)
	}
	started := decodeWorker(t, data)
	if started.Placement != "existing" || started.WorktreeID != "wt_existing" ||
		started.Branch != "icode/existing" || started.SessionID != "ses_work" {
		t.Fatalf("existing worker = %+v", started)
	}
	target.mu.Lock()
	if len(target.startParams) != 1 {
		t.Fatalf("start params = %+v", target.startParams)
	}
	params := target.startParams[0]
	target.mu.Unlock()
	if params.WorktreeID != "wt_existing" || params.Branch != "" || params.BaseRef != "" {
		t.Fatalf("existing start params = %+v", params)
	}
	stopWorker(started.ID)

	// branch:<name> resolves to the managed worktree with that branch.
	body = base()
	body["worktree"] = "branch:icode/existing"
	status, data = start(body)
	if status != http.StatusOK {
		t.Fatalf("start branch: %d %s", status, data)
	}
	byBranch := decodeWorker(t, data)
	if byBranch.Placement != "existing" || byBranch.WorktreeID != "wt_existing" ||
		byBranch.Branch != "icode/existing" {
		t.Fatalf("branch-resolved worker = %+v", byBranch)
	}
	stopWorker(byBranch.ID)

	// worktreeId is accepted as an alias for the ID form.
	body = base()
	delete(body, "worktree")
	body["worktreeId"] = "wt_existing"
	status, data = start(body)
	if status != http.StatusOK {
		t.Fatalf("start worktreeId: %d %s", status, data)
	}
	stopWorker(decodeWorker(t, data).ID)

	// Existing placement cannot be combined with branch or base ref.
	for _, extra := range []map[string]any{
		{"worktree": "wt_existing", "branch": "icode/other"},
		{"worktree": "wt_existing", "baseRef": "main"},
	} {
		body = base()
		for key, value := range extra {
			body[key] = value
		}
		status, data = start(body)
		if status != http.StatusBadRequest || !strings.Contains(string(data), protocol.ErrInvalidRequest) {
			t.Fatalf("combined start %v: %d %s", extra, status, data)
		}
	}
	body = base()
	body["worktree"] = "wt_existing"
	body["worktreeId"] = "wt_work"
	if status, data = start(body); status != http.StatusBadRequest {
		t.Fatalf("conflicting worktree aliases: %d %s", status, data)
	}

	// Primary checkouts, foreign repos, unknown worktrees and unknown branches
	// are rejected before the host is asked to start a worker.
	body = base()
	body["worktree"] = "wt_primary"
	if status, data = start(body); status != http.StatusBadRequest ||
		!strings.Contains(string(data), protocol.ErrInvalidRequest) {
		t.Fatalf("primary worktree: %d %s", status, data)
	}
	for _, spec := range []string{"wt_other", "wt_missing", "branch:missing-branch"} {
		body = base()
		body["worktree"] = spec
		if status, data = start(body); status != http.StatusNotFound ||
			!strings.Contains(string(data), protocol.ErrWorktreeNotFound) {
			t.Fatalf("rejected worktree %q: %d %s", spec, status, data)
		}
	}
	target.mu.Lock()
	if len(target.startParams) != 3 {
		t.Fatalf("rejected starts reached host: %+v", target.startParams)
	}
	target.mu.Unlock()
}

func TestBotWorkerExistingPlacementCleanupRemovesOnlySession(t *testing.T) {
	app, server, _, target, _, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	startExisting := func() WorkerSnapshot {
		t.Helper()
		status, body := botCLIHTTP(t, server, token, http.MethodPost, "/v1/bot/workers", map[string]any{
			"hostId": targetHostID, "repoId": "repo_1", "worktree": "wt_existing",
			"title": "Verify login", "prompt": "Verify it.",
		})
		if status != http.StatusOK {
			t.Fatalf("start existing: %d %s", status, body)
		}
		return decodeWorker(t, body)
	}
	complete := func(worker WorkerSnapshot) {
		t.Helper()
		target.completeTurn("Verified.")
		app.dispatches.pollActiveWorkers(ctx)
	}

	first := startExisting()
	complete(first)
	status, body := botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+first.ID+"/cleanup", map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("cleanup existing: %d %s", status, body)
	}
	cleaned, warnings := decodeWorkerCleanup(t, body)
	if cleaned.CleanedAt == nil || cleaned.Status != "completed" || cleaned.AutoCleaned || len(warnings) != 0 {
		t.Fatalf("cleaned existing = %+v warnings=%q", cleaned, warnings)
	}
	if cleaned.Branch != "icode/existing" || cleaned.WorktreeID != "wt_existing" {
		t.Fatalf("shared worktree metadata changed: %+v", cleaned)
	}
	target.mu.Lock()
	if len(target.removeWorktrees) != 0 {
		t.Fatalf("existing cleanup removed the shared worktree: %+v", target.removeWorktrees)
	}
	if len(target.removeSessions) != 1 || target.removeSessions[0] != "ses_work" {
		t.Fatalf("existing cleanup sessions = %+v", target.removeSessions)
	}
	stops := append([]string(nil), target.stopSessions...)
	target.mu.Unlock()
	if len(stops) == 0 || stops[len(stops)-1] != "ses_work" {
		t.Fatalf("existing cleanup did not stop the session: %+v", stops)
	}

	// Repeating cleanup is idempotent and does not touch the host again.
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+first.ID+"/cleanup", map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("repeat cleanup: %d %s", status, body)
	}
	target.mu.Lock()
	if len(target.removeSessions) != 1 || len(target.removeWorktrees) != 0 {
		t.Fatalf("repeat cleanup touched host: sessions=%v worktrees=%v",
			target.removeSessions, target.removeWorktrees)
	}
	target.mu.Unlock()

	// A session that is already gone still cleans cleanly.
	second := startExisting()
	complete(second)
	target.mu.Lock()
	target.sessionGone = true
	target.mu.Unlock()
	status, body = botCLIHTTP(t, server, token, http.MethodPost,
		"/v1/bot/workers/"+second.ID+"/cleanup", map[string]any{"deleteBranch": true})
	if status != http.StatusOK {
		t.Fatalf("gone-session cleanup: %d %s", status, body)
	}
	if gone := decodeWorker(t, body); gone.CleanedAt == nil {
		t.Fatalf("gone-session cleanup = %+v", gone)
	}
	target.mu.Lock()
	if len(target.removeWorktrees) != 0 {
		t.Fatalf("gone-session cleanup removed worktree: %+v", target.removeWorktrees)
	}
	target.mu.Unlock()

	// Auto-clean never selects existing-placement workers.
	now := time.Now().UTC()
	ended := now.Add(-48 * time.Hour)
	if err := app.store.insertBotDispatch(ctx, BotDispatch{
		ID: "wrk_existing_auto", BotHostID: first.BotHostID, BotID: first.BotID,
		BotChatID: first.BotChatID, TargetHostID: targetHostID, RepoID: "repo_1",
		RepoName: "iCode", WorktreeID: "wt_existing", Branch: "icode/existing",
		SessionID: "ses_old", Title: "Existing", Prompt: "Work.",
		Placement: workerPlacementExisting, Status: botDispatchCompleted,
		CreatedAt: ended, UpdatedAt: ended, EndedAt: &ended,
	}); err != nil {
		t.Fatal(err)
	}
	target.mu.Lock()
	before := len(target.removeWorktrees)
	target.mu.Unlock()
	app.dispatches.autoCleanWorkers(ctx)
	rec, err := app.store.getBotDispatch(ctx, "wrk_existing_auto")
	if err != nil || rec.CleanedAt != nil || rec.AutoCleaned {
		t.Fatalf("existing placement auto-clean = %+v, %v", rec, err)
	}
	target.mu.Lock()
	if len(target.removeWorktrees) != before {
		t.Fatalf("auto-clean selected existing placement: %+v", target.removeWorktrees)
	}
	target.mu.Unlock()
}

func insertSettledDispatch(t *testing.T, app *Server, rec BotDispatch) {
	t.Helper()
	if rec.BotHostID == "" {
		t.Fatal("test dispatch needs BotHostID")
	}
	if err := app.store.insertBotDispatch(context.Background(), rec); err != nil {
		t.Fatal(err)
	}
}

func TestBotWorkerAutoCleanSweep(t *testing.T) {
	app, server, _, target, botHostID, targetHostID, token := setupDispatchEnv(t)
	ctx := context.Background()
	now := time.Now().UTC()
	mk := func(id, placement, worktreeID, status string, ended *time.Time, updated time.Time) BotDispatch {
		return BotDispatch{
			ID: id, BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
			TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
			WorktreeID: worktreeID, WorktreePath: "/work/" + worktreeID,
			Branch: "icode/" + worktreeID, SessionID: "ses_" + id,
			Title: "Worker", Prompt: "Work.", Placement: placement,
			Status: status, CreatedAt: now.Add(-48 * time.Hour), UpdatedAt: updated, EndedAt: ended,
		}
	}
	oldEnded := now.Add(-25 * time.Hour)
	recentEnded := now.Add(-23 * time.Hour)
	insertSettledDispatch(t, app, mk("wrk_old_new", workerPlacementNew, "wt_auto_ok", botDispatchCompleted, &oldEnded, oldEnded))
	insertSettledDispatch(t, app, mk("wrk_recent", workerPlacementNew, "wt_recent", botDispatchCompleted, &recentEnded, recentEnded))
	insertSettledDispatch(t, app, mk("wrk_existing", workerPlacementExisting, "wt_existing_auto", botDispatchCompleted, &oldEnded, oldEnded))
	// EndedAt absent: the updated timestamp supplies the grace cutoff.
	insertSettledDispatch(t, app, mk("wrk_updated", workerPlacementNew, "wt_auto_updated", botDispatchStopped, nil, oldEnded))
	cleanedRec := mk("wrk_cleaned", workerPlacementNew, "wt_cleaned", botDispatchFailed, &oldEnded, oldEnded)
	insertSettledDispatch(t, app, cleanedRec)
	if ok, err := app.store.markBotDispatchCleaned(ctx, cleanedRec.ID, now.Add(-time.Hour)); err != nil || !ok {
		t.Fatalf("mark cleaned = %v, %v", ok, err)
	}
	// A still-active worker with an old timestamp is never eligible.
	insertSettledDispatch(t, app, BotDispatch{
		ID: "wrk_running", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
		TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
		WorktreeID: "wt_running", Branch: "icode/wt_running", SessionID: "ses_running",
		Title: "Running", Prompt: "Work.", Placement: workerPlacementNew,
		Status: botDispatchRunning, CreatedAt: now.Add(-72 * time.Hour), UpdatedAt: now.Add(-72 * time.Hour),
	})

	app.dispatches.autoCleanWorkers(ctx)

	target.mu.Lock()
	removals := append([]protocol.WorktreeRemoveParams(nil), target.removeWorktrees...)
	target.mu.Unlock()
	if len(removals) != 2 {
		t.Fatalf("auto-clean removals = %+v", removals)
	}
	removed := map[string]protocol.WorktreeRemoveParams{}
	for _, removal := range removals {
		if !removal.RequireMergedAndClean || !removal.DeleteBranch || !removal.RemoveSessions {
			t.Fatalf("auto-clean params = %+v", removal)
		}
		removed[removal.WorktreeID] = removal
	}
	for _, want := range []string{"wt_auto_ok", "wt_auto_updated"} {
		if _, ok := removed[want]; !ok {
			t.Fatalf("auto-clean removed %v, want %s", removed, want)
		}
	}
	for _, skip := range []string{"wt_recent", "wt_existing_auto", "wt_cleaned", "wt_running"} {
		if _, ok := removed[skip]; ok {
			t.Fatalf("auto-clean selected %s: %+v", skip, removed)
		}
	}

	oldNew, err := app.store.getBotDispatch(ctx, "wrk_old_new")
	if err != nil || oldNew.CleanedAt == nil || !oldNew.AutoCleaned || oldNew.Status != botDispatchCompleted {
		t.Fatalf("auto-cleaned record = %+v, %v", oldNew, err)
	}
	updated, err := app.store.getBotDispatch(ctx, "wrk_updated")
	if err != nil || updated.CleanedAt == nil || !updated.AutoCleaned {
		t.Fatalf("updated-timestamp record = %+v, %v", updated, err)
	}
	for _, id := range []string{"wrk_recent", "wrk_existing", "wrk_running"} {
		rec, err := app.store.getBotDispatch(ctx, id)
		if err != nil || rec.CleanedAt != nil || rec.AutoCleaned {
			t.Fatalf("%s should remain uncleaned: %+v, %v", id, rec, err)
		}
	}

	status, body := botCLIHTTP(t, server, token, http.MethodGet, "/v1/bot/workers/wrk_old_new", nil)
	if status != http.StatusOK {
		t.Fatalf("get auto-cleaned worker: %d %s", status, body)
	}
	snap := decodeWorker(t, body)
	if snap.Placement != "new" || !snap.AutoCleaned || snap.CleanedAt == nil {
		t.Fatalf("auto-cleaned snapshot = %+v", snap)
	}

	// The sweep is idempotent: a second pass calls the host for nothing.
	target.mu.Lock()
	before := len(target.removeWorktrees)
	target.mu.Unlock()
	app.dispatches.autoCleanWorkers(ctx)
	target.mu.Lock()
	after := len(target.removeWorktrees)
	target.mu.Unlock()
	if after != before {
		t.Fatalf("second sweep called host: before=%d after=%d", before, after)
	}
}

func TestBotWorkerAutoCleanSkipsUnsafe(t *testing.T) {
	for _, code := range []string{
		protocol.ErrWorktreeNotMerged,
		protocol.ErrWorktreeDirty,
		protocol.ErrWorktreeInUse,
		protocol.ErrWorktreeNotFound,
	} {
		t.Run(code, func(t *testing.T) {
			app, _, _, target, botHostID, targetHostID, _ := setupDispatchEnv(t)
			ctx := context.Background()
			ended := time.Now().UTC().Add(-48 * time.Hour)
			insertSettledDispatch(t, app, BotDispatch{
				ID: "wrk_skip", BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
				TargetHostID: targetHostID, RepoID: "repo_1", RepoName: "iCode",
				WorktreeID: "wt_unsafe", Branch: "icode/wt_unsafe", SessionID: "ses_unsafe",
				Title: "Unsafe", Prompt: "Work.", Placement: workerPlacementNew,
				Status: botDispatchCompleted, CreatedAt: ended, UpdatedAt: ended, EndedAt: &ended,
			})
			target.mu.Lock()
			target.worktreeRemoveErrs = map[string]error{
				"wt_unsafe": protocol.Errorf(code, "not eligible"),
			}
			target.mu.Unlock()
			app.dispatches.autoCleanWorkers(ctx)
			rec, err := app.store.getBotDispatch(ctx, "wrk_skip")
			if err != nil || rec.CleanedAt != nil || rec.AutoCleaned {
				t.Fatalf("unsafe worker was cleaned: %+v, %v", rec, err)
			}
			target.mu.Lock()
			calls := len(target.removeWorktrees)
			target.mu.Unlock()
			if calls != 1 {
				t.Fatalf("host calls = %d, want 1", calls)
			}
			// Failed checks are retried on the next sweep.
			app.dispatches.autoCleanWorkers(ctx)
			target.mu.Lock()
			calls = len(target.removeWorktrees)
			target.mu.Unlock()
			if calls != 2 {
				t.Fatalf("retry host calls = %d, want 2", calls)
			}
		})
	}
}

func TestBotWorkerAutoCleanContinuesAfterHostErrorAndOfflineHost(t *testing.T) {
	app, server, _, target, botHostID, targetHostID, _ := setupDispatchEnv(t)
	ctx := context.Background()
	ended := time.Now().UTC().Add(-48 * time.Hour)
	insertEligible := func(id, targetHost, worktreeID string) {
		t.Helper()
		insertSettledDispatch(t, app, BotDispatch{
			ID: id, BotHostID: botHostID, BotID: "bot_nova", BotChatID: "ses_home",
			TargetHostID: targetHost, RepoID: "repo_1", RepoName: "iCode",
			WorktreeID: worktreeID, Branch: "icode/" + worktreeID, SessionID: "ses_" + id,
			Title: "Worker", Prompt: "Work.", Placement: workerPlacementNew,
			Status: botDispatchCompleted, CreatedAt: ended, UpdatedAt: ended, EndedAt: &ended,
		})
	}
	insertEligible("wrk_fail", targetHostID, "wt_fail")
	insertEligible("wrk_ok", targetHostID, "wt_ok")
	offlineHostID, _ := enrollHost(t, server)
	insertEligible("wrk_offline", offlineHostID, "wt_offline")
	target.mu.Lock()
	target.worktreeRemoveErrs = map[string]error{
		"wt_fail": protocol.Errorf(protocol.ErrInternal, "boom"),
	}
	target.mu.Unlock()

	app.dispatches.autoCleanWorkers(ctx)

	failed, err := app.store.getBotDispatch(ctx, "wrk_fail")
	if err != nil || failed.CleanedAt != nil {
		t.Fatalf("failed worker = %+v, %v", failed, err)
	}
	okRec, err := app.store.getBotDispatch(ctx, "wrk_ok")
	if err != nil || okRec.CleanedAt == nil || !okRec.AutoCleaned {
		t.Fatalf("ok worker = %+v, %v", okRec, err)
	}
	offline, err := app.store.getBotDispatch(ctx, "wrk_offline")
	if err != nil || offline.CleanedAt != nil {
		t.Fatalf("offline worker = %+v, %v", offline, err)
	}
	target.mu.Lock()
	defer target.mu.Unlock()
	seen := map[string]bool{}
	for _, removal := range target.removeWorktrees {
		seen[removal.WorktreeID] = true
	}
	if !seen["wt_fail"] || !seen["wt_ok"] || seen["wt_offline"] {
		t.Fatalf("auto-clean removals = %+v", target.removeWorktrees)
	}
}

func TestBotGroupWorkerSnapshotCarriesPlacement(t *testing.T) {
	dispatch := BotDispatch{
		ID: "wrk_1", Title: "Verify", Status: botDispatchRunning, Branch: "icode/existing",
		Placement: workerPlacementExisting, WorktreeID: "wt_existing", SessionID: "ses_1",
		TargetHostID: "host_1", RepoID: "repo_1",
	}
	snap := groupWorkerSnapshot(dispatch)
	if snap.Placement != workerPlacementExisting || snap.Branch != "icode/existing" {
		t.Fatalf("group worker snapshot = %+v", snap)
	}
	data, err := json.Marshal(snap)
	if err != nil || !strings.Contains(string(data), `"placement":"existing"`) {
		t.Fatalf("group worker JSON = %s, %v", data, err)
	}
}
