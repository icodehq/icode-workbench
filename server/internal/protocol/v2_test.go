package protocol

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestSessionSnapshotReferencesWorktree(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	session := SessionSnapshot{
		ID: "ses_1", WorktreeID: "wt_1", Title: "test", Harness: "claude",
		ProviderID: "prov_1", State: "live", CreatedAt: now, UpdatedAt: now,
	}
	data, err := json.Marshal(session)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, `"worktreeId":"wt_1"`) {
		t.Fatalf("session JSON = %s", text)
	}
	if strings.Contains(text, `"worktree":`) {
		t.Fatalf("session JSON embeds a worktree: %s", text)
	}
	var decoded SessionSnapshot
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.WorktreeID != "wt_1" || decoded.Title != "test" || decoded.State != "live" {
		t.Fatalf("decoded = %+v", decoded)
	}
}

func TestWorkspaceOverviewRoundTrip(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	overview := WorkspaceOverview{
		GeneratedAt: now,
		Repos: []RepoOverview{{
			Repo: RepoSnapshot{
				ID: "repo_1", Path: "/repo", Name: "repo", DefaultBranch: "main",
				Available: true, CreatedAt: now, UpdatedAt: now,
			},
			Worktrees: []WorktreeOverview{{
				Worktree: WorktreeSnapshot{
					ID: "wt_1", RepoID: "repo_1", Kind: "primary", Path: "/repo",
					Branch: "main", BaseRef: "main", BaseOID: "abc",
					State: "ready", CreatedAt: now, UpdatedAt: now,
				},
				Sessions: []SessionSnapshot{{
					ID: "ses_1", WorktreeID: "wt_1", Title: "one", Harness: "claude",
					ProviderID: "prov_1", State: "live", CreatedAt: now, UpdatedAt: now,
				}},
			}},
		}},
		Warnings: []string{"warning"},
	}
	data, err := json.Marshal(overview)
	if err != nil {
		t.Fatal(err)
	}
	var decoded WorkspaceOverview
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Repos) != 1 || decoded.Repos[0].Repo.ID != "repo_1" {
		t.Fatalf("repos = %+v", decoded.Repos)
	}
	if len(decoded.Repos[0].Worktrees) != 1 ||
		len(decoded.Repos[0].Worktrees[0].Sessions) != 1 ||
		decoded.Repos[0].Worktrees[0].Sessions[0].WorktreeID != "wt_1" {
		t.Fatalf("worktrees = %+v", decoded.Repos[0].Worktrees)
	}
	if len(decoded.Warnings) != 1 {
		t.Fatalf("warnings = %+v", decoded.Warnings)
	}
}

func TestHostEventRoundTrip(t *testing.T) {
	event := HostEvent{
		Kind: HostEventSessionChanged,
		Session: &SessionSnapshot{
			ID: "ses_1", WorktreeID: "wt_1", State: "exited",
		},
	}
	data, err := json.Marshal(event)
	if err != nil {
		t.Fatal(err)
	}
	var decoded HostEvent
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Kind != HostEventSessionChanged || decoded.Session == nil || decoded.Session.ID != "ses_1" {
		t.Fatalf("event = %+v", decoded)
	}
	removed := HostEvent{Kind: HostEventWorktreeRemoved, RemovedID: "wt_1"}
	data, err = json.Marshal(removed)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"removedId":"wt_1"`) {
		t.Fatalf("removed JSON = %s", data)
	}
}

func TestHarnessSnapshotDoesNotExposeArgv(t *testing.T) {
	harness := HarnessSnapshot{
		ID: "claude", Label: "Claude Code", Group: "primary",
		Status: "available",
		Capabilities: HarnessCapabilities{
			Hook: true, ResumeMode: "token",
		},
	}
	data, err := json.Marshal(harness)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if strings.Contains(text, "argv") || strings.Contains(text, "executable") {
		t.Fatalf("harness JSON exposes launch details: %s", text)
	}
	if !strings.Contains(text, `"resumeMode":"token"`) {
		t.Fatalf("harness JSON = %s", text)
	}
}
