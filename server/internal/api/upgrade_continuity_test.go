package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

func upgradeTestServer(t *testing.T, mutate func(*Options)) (*Server, *httptest.Server, string) {
	t.Helper()
	dir := t.TempDir()
	opts := Options{
		DataDir: dir, MasterKey: bytes.Repeat([]byte{9}, 32), AdminToken: "admin_test",
		APIVersion: "0.105.0", ArchitectureMinVersion: "0.105.0",
	}
	if mutate != nil {
		mutate(&opts)
	}
	app, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	server := httptest.NewServer(app.Handler())
	t.Cleanup(server.Close)
	return app, server, dir
}

func TestMetaContinuityAndUpdatePolicyEndpoints(t *testing.T) {
	dir := t.TempDir()
	continuityFile := filepath.Join(dir, "continuity.json")
	state := runtime.ContinuityState{
		Schema: 1, Architecture: runtime.ArchitectureVersion,
		FirstBootAt: time.Now().UTC(), FromVersion: "0.104.0", ToVersion: "0.105.0",
		MigrationID: "mig_test",
		Impacted:    runtime.ContinuityImpacted{Total: 2, Terminals: 1, Chats: 1},
	}
	if err := runtime.WriteJSONAtomic(continuityFile, state); err != nil {
		t.Fatal(err)
	}
	updateFile := filepath.Join(dir, "update.json")
	if err := runtime.WriteJSONAtomic(updateFile, runtime.UpdateState{
		TargetVersion: "0.106.0", Mandatory: true, Restricted: true,
		BlockNewSessions: true, BlockNewTurns: true, Reason: "security update required",
	}); err != nil {
		t.Fatal(err)
	}
	_, server, _ := upgradeTestServer(t, func(opts *Options) {
		opts.ContinuityFile = continuityFile
		opts.UpdateStateFile = updateFile
	})

	status, body := adminDo(t, server, http.MethodGet, "/v1/meta", nil)
	if status != http.StatusOK {
		t.Fatalf("meta: %d %s", status, body)
	}
	var meta struct {
		ProtocolVersion int `json:"protocolVersion"`
		SupportedHost   struct {
			Min int `json:"min"`
			Max int `json:"max"`
		} `json:"supportedHostProtocol"`
		Capabilities map[string]bool `json:"capabilities"`
		Update       *struct {
			Restricted       bool   `json:"restricted"`
			BlockNewSessions bool   `json:"blockNewSessions"`
			TargetVersion    string `json:"targetVersion"`
		} `json:"update"`
	}
	if err := json.Unmarshal(body, &meta); err != nil {
		t.Fatal(err)
	}
	if meta.ProtocolVersion != protocol.Version || meta.SupportedHost.Min != protocol.MinSupportedVersion ||
		meta.SupportedHost.Max != protocol.Version {
		t.Fatalf("meta protocol = %+v", meta)
	}
	if !meta.Capabilities["updatePolicy"] || !meta.Capabilities["downgradeGuard"] || !meta.Capabilities["continuity"] {
		t.Fatalf("capabilities = %+v", meta.Capabilities)
	}
	if meta.Update == nil || !meta.Update.Restricted || !meta.Update.BlockNewSessions || meta.Update.TargetVersion != "0.106.0" {
		t.Fatalf("meta update = %+v", meta.Update)
	}

	status, body = adminDo(t, server, http.MethodGet, "/v1/continuity", nil)
	if status != http.StatusOK {
		t.Fatalf("continuity: %d %s", status, body)
	}
	var continuity struct {
		NeedsSummary bool                     `json:"needsSummary"`
		Continuity   *runtime.ContinuityState `json:"continuity"`
	}
	if err := json.Unmarshal(body, &continuity); err != nil {
		t.Fatal(err)
	}
	if !continuity.NeedsSummary || continuity.Continuity == nil || continuity.Continuity.Impacted.Total != 2 {
		t.Fatalf("continuity = %+v", continuity)
	}
	status, body = adminDo(t, server, http.MethodPost, "/v1/continuity/summary-shown", nil)
	if status != http.StatusOK || !strings.Contains(string(body), "summaryShownAt") {
		t.Fatalf("summary shown: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, "/v1/continuity/ack", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"needsSummary":false`) {
		t.Fatalf("ack: %d %s", status, body)
	}
}

func TestUpdatePolicyBlocksNewSessionsAndTurnsButAllowsReads(t *testing.T) {
	dir := t.TempDir()
	updateFile := filepath.Join(dir, "update.json")
	if err := runtime.WriteJSONAtomic(updateFile, runtime.UpdateState{
		TargetVersion: "0.106.0", Mandatory: true, Restricted: true,
		BlockNewSessions: true, BlockNewTurns: true, Reason: "install security update",
	}); err != nil {
		t.Fatal(err)
	}
	_, server, _ := upgradeTestServer(t, func(opts *Options) { opts.UpdateStateFile = updateFile })
	for _, path := range []string{
		"/v1/hosts/hst_x/worktrees/wt_1/sessions",
		"/v1/hosts/hst_x/bots/bot_1/chats/fresh",
		"/v1/hosts/hst_x/sessions/ses_1/prompt",
		"/v1/hosts/hst_x/sessions/ses_1/terminal/prompt",
		"/v1/hosts/hst_x/sessions/ses_1/queue",
		"/v1/groups/grp_1/posts",
		"/v1/groups/grp_1/turns/trn_1/retry",
	} {
		status, body := adminDo(t, server, http.MethodPost, path, map[string]any{"text": "hello"})
		if status != http.StatusConflict || !strings.Contains(string(body), protocol.ErrUpdateRequired) {
			t.Fatalf("POST %s = %d %s, want 409 update_required", path, status, body)
		}
	}
	if status, body := adminDo(t, server, http.MethodGet, "/v1/meta", nil); status != http.StatusOK {
		t.Fatalf("GET meta blocked: %d %s", status, body)
	}
	if status, body := adminDo(t, server, http.MethodGet, "/v1/hosts", nil); status != http.StatusOK {
		t.Fatalf("GET hosts blocked: %d %s", status, body)
	}
	// Non-new-turn writes (e.g. permission response) stay available so
	// running sessions can finish.
	status, body := adminDo(t, server, http.MethodPost, "/v1/hosts/hst_x/sessions/ses_1/permissions",
		map[string]any{"requestId": "perm_1", "decision": "allow"})
	if status == http.StatusConflict && strings.Contains(string(body), protocol.ErrUpdateRequired) {
		t.Fatalf("permission response was blocked: %d %s", status, body)
	}
	if err := runtime.WriteJSONAtomic(updateFile, runtime.UpdateState{Restricted: false}); err != nil {
		t.Fatal(err)
	}
	status, body = adminDo(t, server, http.MethodPost, "/v1/hosts/hst_x/worktrees/wt_1/sessions",
		map[string]any{"kind": "terminal", "harness": "shell"})
	if status == http.StatusConflict || status == http.StatusBadRequest {
		if strings.Contains(string(body), protocol.ErrUpdateRequired) {
			t.Fatalf("session create still blocked after policy clear: %d %s", status, body)
		}
	}
}

func TestNegotiateHostProtocolRanges(t *testing.T) {
	cases := []struct {
		name    string
		hello   protocol.HostHello
		want    int
		wantErr bool
	}{
		{"legacy exact v2", protocol.HostHello{ProtocolVersion: 2}, 2, false},
		{"new range picks max", protocol.HostHello{ProtocolVersion: 2, ProtocolMin: 2, ProtocolMax: 3}, 3, false},
		{"host capped at 2", protocol.HostHello{ProtocolVersion: 2, ProtocolMin: 1, ProtocolMax: 2}, 2, false},
		{"host too old", protocol.HostHello{ProtocolVersion: 1, ProtocolMin: 1, ProtocolMax: 1}, 0, true},
		{"host future only", protocol.HostHello{ProtocolVersion: 4, ProtocolMin: 4, ProtocolMax: 5}, 0, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := negotiateHostProtocol(tc.hello)
			if tc.wantErr {
				if ok {
					t.Fatalf("negotiate = %d, want failure", got)
				}
				return
			}
			if !ok || got != tc.want {
				t.Fatalf("negotiate = %d ok=%v, want %d", got, ok, tc.want)
			}
		})
	}
}

func TestContinuityEndpointWithoutMarker(t *testing.T) {
	_, server, _ := upgradeTestServer(t, func(opts *Options) {
		opts.ContinuityFile = filepath.Join(t.TempDir(), "missing.json")
	})
	status, body := adminDo(t, server, http.MethodGet, "/v1/continuity", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"needsSummary":false`) {
		t.Fatalf("continuity missing: %d %s", status, body)
	}
	if _, err := os.Stat("/nonexistent"); err == nil {
		t.Fatal("unreachable")
	}
}
