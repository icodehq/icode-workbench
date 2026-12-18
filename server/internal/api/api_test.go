package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

func newTestServer(t *testing.T) (*Server, *httptest.Server, string) {
	t.Helper()
	dataDir := t.TempDir()
	app, err := New(Options{
		DataDir: dataDir, MasterKey: bytes.Repeat([]byte{7}, 32), AdminToken: "admin_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	server := httptest.NewServer(app.Handler())
	t.Cleanup(server.Close)
	return app, server, dataDir
}

func adminDo(t *testing.T, server *httptest.Server, method, path string, body any) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

func TestEnrollmentAndHostConnection(t *testing.T) {
	app, server, _ := newTestServer(t)
	status, body := adminDo(t, server, http.MethodPost, "/v1/enrollment-tokens", map[string]any{"label": "test"})
	if status != http.StatusOK {
		t.Fatalf("create token: %d %s", status, body)
	}
	var tokenResponse struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &tokenResponse); err != nil || tokenResponse.Token == "" {
		t.Fatalf("token response: %s", body)
	}

	enrollBody := map[string]string{
		"enrollmentToken": tokenResponse.Token, "name": "host-a",
		"platform": "linux", "arch": "amd64", "version": "test",
	}
	resp, err := http.Post(server.URL+"/v1/hosts/enroll", "application/json", mustJSON(t, enrollBody))
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("enroll: %d %s", resp.StatusCode, data)
	}
	var enrolled struct {
		HostID    string `json:"hostId"`
		HostToken string `json:"hostToken"`
	}
	if err := json.Unmarshal(data, &enrolled); err != nil || enrolled.HostID == "" || enrolled.HostToken == "" {
		t.Fatalf("enroll response: %s", data)
	}

	// Enrollment tokens are single-use.
	resp, err = http.Post(server.URL+"/v1/hosts/enroll", "application/json", mustJSON(t, enrollBody))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("second enroll status = %d", resp.StatusCode)
	}

	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + enrolled.HostToken}}, protocol.Options{})
	if err != nil {
		t.Fatalf("host dial: %v", err)
	}
	defer conn.CloseNow()
	var hello protocol.HostHelloResult
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	err = conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: enrolled.HostID, HostVersion: "test",
		Platform: "linux", Arch: "amd64",
	}, &hello)
	cancel()
	if err != nil {
		t.Fatalf("hello: %v", err)
	}
	if hello.HeartbeatIntervalMS == 0 {
		t.Fatal("hello result missing heartbeat interval")
	}
	deadline := time.Now().Add(2 * time.Second)
	for !app.hosts.IsOnline(enrolled.HostID) {
		if time.Now().After(deadline) {
			t.Fatal("host never marked online")
		}
		time.Sleep(10 * time.Millisecond)
	}

	status, body = adminDo(t, server, http.MethodGet, "/v1/hosts", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"online":true`) {
		t.Fatalf("hosts: %d %s", status, body)
	}
}

func TestProviderEncryptionAndResolveGrant(t *testing.T) {
	app, server, _ := newTestServer(t)
	status, body := adminDo(t, server, http.MethodPost, "/v1/providers", map[string]string{
		"harness": "claude", "name": "test", "baseUrl": "https://example.invalid",
		"model": "mock", "apiKey": "sk-secret-value",
	})
	if status != http.StatusOK {
		t.Fatalf("create provider: %d %s", status, body)
	}
	if strings.Contains(string(body), "sk-secret-value") {
		t.Fatal("create response leaked key")
	}
	var created struct {
		Provider provider.Metadata `json:"provider"`
	}
	if err := json.Unmarshal(body, &created); err != nil || created.Provider.ID == "" {
		t.Fatalf("provider response: %s", body)
	}
	status, body = adminDo(t, server, http.MethodGet, "/v1/providers", nil)
	if status != http.StatusOK || strings.Contains(string(body), "sk-secret-value") {
		t.Fatalf("list providers: %d %s", status, body)
	}
	cfg, err := app.providers.Get(context.Background(), created.Provider.ID)
	if err != nil || cfg.APIKey.Reveal() != "sk-secret-value" {
		t.Fatalf("stored provider = %v, %v", cfg, err)
	}

	// Enroll a host and resolve the provider with and without a grant.
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	var denied protocol.ProviderResolveResult
	err = conn.Call(ctx, protocol.MethodProviderResolve, protocol.ProviderResolveParams{ProviderID: created.Provider.ID}, &denied)
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) || rpc.Data == nil || rpc.Data.Code != protocol.ErrForbidden {
		t.Fatalf("resolve without grant = %v", err)
	}

	hc, ok := app.hosts.Connection(hostID)
	if !ok {
		t.Fatal("host not online")
	}
	hc.Grant(created.Provider.ID)
	var resolved protocol.ProviderResolveResult
	if err := conn.Call(ctx, protocol.MethodProviderResolve, protocol.ProviderResolveParams{ProviderID: created.Provider.ID}, &resolved); err != nil {
		t.Fatalf("resolve with grant: %v", err)
	}
	if resolved.Provider.APIKey != "sk-secret-value" {
		t.Fatalf("resolved key = %q", resolved.Provider.APIKey)
	}
}

func TestWrongMasterKeyFailsClosed(t *testing.T) {
	dataDir := t.TempDir()
	app, err := New(Options{DataDir: dataDir, MasterKey: bytes.Repeat([]byte{1}, 32), AdminToken: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.providers.Create(context.Background(), ProviderInput{
		Harness: provider.Claude, Name: "test", BaseURL: "https://example.invalid",
		Model: "mock", APIKey: "sk-test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := app.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := New(Options{DataDir: dataDir, MasterKey: bytes.Repeat([]byte{2}, 32), AdminToken: "admin"}); err == nil {
		t.Fatal("wrong master key accepted")
	}
}

func TestEventsWSAndHostOffline(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	streamCh := make(chan string, 1)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodHostSubscribe:
					var request protocol.HostSubscribeParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					streamCh <- request.StreamID
					return protocol.HostSubscribeResult{Subscribed: true}, nil
				case protocol.MethodSessionList:
					return protocol.SessionListResult{Sessions: []protocol.SessionSnapshot{{
						ID: "ses_list", State: "live",
					}}}, nil
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID+"/sessions", nil)
		if status == http.StatusOK && strings.Contains(string(body), "ses_list") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("session forwarding failed: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}

	status, body := adminDo(t, server, http.MethodPost, "/v1/ws-tickets", map[string]string{
		"purpose": "events", "hostId": hostID,
	})
	if status != http.StatusOK {
		t.Fatalf("ticket: %d %s", status, body)
	}
	var ticket struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(body, &ticket); err != nil {
		t.Fatal(err)
	}
	eventsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/hosts/" + hostID + "/events?ticket=" + ticket.Ticket
	events, _, err := websocket.Dial(context.Background(), eventsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer events.CloseNow()

	ready := readWSFrame(t, events)
	if ready["type"] != "ready" {
		t.Fatalf("ready frame = %v", ready)
	}
	var streamID string
	select {
	case streamID = <-streamCh:
	case <-time.After(2 * time.Second):
		t.Fatal("host subscription not opened")
	}
	if err := conn.SendStream(ctx, streamID, protocol.StreamHostEvent, protocol.HostEvent{
		Kind: protocol.HostEventSessionChanged,
		Session: &protocol.SessionSnapshot{
			ID: "ses_event", State: "live",
		},
	}); err != nil {
		t.Fatal(err)
	}
	event := readWSFrame(t, events)
	if event["type"] != "event" || event["event"] != protocol.StreamHostEvent {
		t.Fatalf("event frame = %v", event)
	}
	payload, _ := json.Marshal(event["payload"])
	if !strings.Contains(string(payload), "ses_event") {
		t.Fatalf("event payload = %s", payload)
	}
	events.CloseNow()
	conn.CloseNow()
	deadline = time.Now().Add(2 * time.Second)
	for {
		status, body = adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID+"/sessions", nil)
		if status == http.StatusServiceUnavailable && strings.Contains(string(body), protocol.ErrHostOffline) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("offline behavior: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestWorkspaceRoutes(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				repo := protocol.RepoSnapshot{ID: "repo_1", Path: "/repo", Name: "repo", DefaultBranch: "main", Available: true}
				worktree := protocol.WorktreeSnapshot{ID: "wt_1", RepoID: "repo_1", Kind: "primary", Path: "/repo", Branch: "main", State: "ready"}
				switch method {
				case protocol.MethodHostOverview:
					return protocol.WorkspaceOverview{
						Repos: []protocol.RepoOverview{{
							Repo: repo,
							Worktrees: []protocol.WorktreeOverview{{
								Worktree: worktree,
								Sessions: []protocol.SessionSnapshot{{ID: "ses_1", WorktreeID: "wt_1", State: "live"}},
							}},
						}},
					}, nil
				case protocol.MethodRepoList:
					return protocol.RepoListResult{Repositories: []protocol.RepoSnapshot{repo}}, nil
				case protocol.MethodFSBrowse:
					return protocol.FsBrowseResult{
						Path: "/home", Parent: "/", Home: "/home",
						Entries: []protocol.FsEntry{{Name: "repo", Path: "/home/repo", HasGit: true}},
					}, nil
				case protocol.MethodRepoInspect:
					return protocol.RepoInspection{
						Kind: "gitless", Path: "/home/project", CanInitialize: true,
					}, nil
				case protocol.MethodRepoCredentialPersist:
					return protocol.RepoCredentialPersistResult{Status: "skipped"}, nil
				case protocol.MethodSSHStatus:
					return protocol.SSHStatus{
						SSHAvailable: true, KeyExists: true,
						Keys: []protocol.SSHKeyInfo{{Path: "/repo/.git/icode/ssh/id_ed25519"}},
					}, nil
				case protocol.MethodSSHGenerate:
					return protocol.SSHGenerateResult{Status: "exists", KeyPath: "/key"}, nil
				case protocol.MethodSSHTest:
					return protocol.SSHTestResult{Status: "ok"}, nil
				case protocol.MethodSSHTrust:
					return protocol.SSHTrustResult{Status: "trusted"}, nil
				case protocol.MethodRepoAdd:
					return repo, nil
				case protocol.MethodRepoRemove:
					return protocol.RepoRemoveResult{RepoID: "repo_1"}, nil
				case protocol.MethodWorktreeList:
					return protocol.WorktreeListResult{Worktrees: []protocol.WorktreeSnapshot{worktree}}, nil
				case protocol.MethodBranchList:
					var request protocol.BranchListParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, protocol.InvalidParamsError("invalid branch list params")
					}
					branches := []protocol.BranchSnapshot{{Name: "main", FullName: "refs/heads/main", Head: true, Local: true}}
					if request.IncludeRemotes {
						branches = append(branches, protocol.BranchSnapshot{
							Name: "origin/main", FullName: "refs/remotes/origin/main", Local: false,
						})
					}
					return protocol.BranchListResult{Branches: branches}, nil
				case protocol.MethodSessionList:
					return protocol.SessionListResult{Sessions: []protocol.SessionSnapshot{{ID: "ses_1", WorktreeID: "wt_1", State: "live"}}}, nil
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID, nil)
		if status == http.StatusOK && strings.Contains(string(body), `"online":true`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("host not online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}

	cases := []struct {
		method string
		path   string
		body   any
		want   string
	}{
		{http.MethodGet, "/v1/hosts/" + hostID + "/overview", nil, `"repo_1"`},
		{http.MethodGet, "/v1/hosts/" + hostID + "/repos", nil, `"repositories"`},
		{http.MethodPost, "/v1/hosts/" + hostID + "/fs/browse", map[string]string{"path": "/home"}, `"hasGit":true`},
		{http.MethodPost, "/v1/hosts/" + hostID + "/repos/inspect", map[string]string{"path": "/home/project"}, `"gitless"`},
		{http.MethodPost, "/v1/hosts/" + hostID + "/repos/credentialPersist", map[string]string{"mode": "skip"}, `"skipped"`},
		{http.MethodPost, "/v1/hosts/" + hostID + "/ssh/status", map[string]string{}, `"sshAvailable":true`},
		{http.MethodPost, "/v1/hosts/" + hostID + "/ssh/test", map[string]string{"url": "git@example.com:x/y"}, `"ok"`},
		{http.MethodPost, "/v1/hosts/" + hostID + "/repos", map[string]string{"path": "/repo"}, `"repo_1"`},
		{http.MethodDelete, "/v1/hosts/" + hostID + "/repos/repo_1", nil, `"repo_1"`},
		{http.MethodGet, "/v1/hosts/" + hostID + "/repos/repo_1/worktrees", nil, `"wt_1"`},
		{http.MethodGet, "/v1/hosts/" + hostID + "/repos/repo_1/branches", nil, `"main"`},
		{http.MethodGet, "/v1/hosts/" + hostID + "/repos/repo_1/branches?includeRemotes=true", nil, `"origin/main"`},
		{http.MethodGet, "/v1/hosts/" + hostID + "/sessions?worktreeId=wt_1", nil, `"ses_1"`},
	}
	for _, tc := range cases {
		status, body := adminDo(t, server, tc.method, tc.path, tc.body)
		if status != http.StatusOK || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s %s = %d %s", tc.method, tc.path, status, body)
		}
	}
}

func TestFileRangeRoute(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				if method != protocol.MethodFileRange {
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
				var request protocol.FileRangeParams
				if err := json.Unmarshal(params, &request); err != nil {
					return nil, err
				}
				switch request.Path {
				case "doc.pdf":
					data := []byte("%PDF-1.7")
					return protocol.FileRangeResult{
						Path: request.Path, Offset: request.Offset, Size: 4096,
						ETag: "sha256:doc", DataB64: protocol.EncodeBase64(data),
					}, nil
				case "tail.pdf":
					return protocol.FileRangeResult{
						Path: request.Path, Offset: request.Offset, Size: 100,
						ETag: "sha256:tail", EOF: true,
						DataB64: protocol.EncodeBase64([]byte("%PDF")),
					}, nil
				case "deck.pptx":
					return protocol.FileRangeResult{
						Path: request.Path, Offset: request.Offset, Size: 4096,
						ETag: "sha256:deck", DataB64: protocol.EncodeBase64([]byte("PK\x03\x04")),
					}, nil
				case "large.pdf":
					return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file is too large")
				default:
					return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID, nil)
		if status == http.StatusOK && strings.Contains(string(body), `"online":true`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("host not online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}

	base := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/range"
	status, body := adminDo(t, server, http.MethodGet, base+"?path=doc.pdf&offset=100&length=32", nil)
	if status != http.StatusOK {
		t.Fatalf("range = %d %s", status, body)
	}
	var result protocol.FileRangeResult
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	decoded, err := protocol.DecodeBase64(result.DataB64, int(protocol.MaxFileRangeBytes))
	if err != nil || string(decoded) != "%PDF-1.7" {
		t.Fatalf("decoded = %q, err = %v", decoded, err)
	}
	if result.Offset != 100 || result.Size != 4096 || result.ETag != "sha256:doc" || result.EOF {
		t.Fatalf("result = %+v", result)
	}

	status, body = adminDo(t, server, http.MethodGet, base+"?path=tail.pdf&offset=96&length=16", nil)
	if status != http.StatusOK {
		t.Fatalf("tail = %d %s", status, body)
	}
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	if !result.EOF || result.Size != 100 {
		t.Fatalf("tail result = %+v", result)
	}

	status, body = adminDo(t, server, http.MethodGet, base+"?path=deck.pptx&offset=0&length=4", nil)
	if status != http.StatusOK {
		t.Fatalf("office range = %d %s", status, body)
	}
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	decoded, err = protocol.DecodeBase64(result.DataB64, int(protocol.MaxFileRangeBytes))
	if err != nil || string(decoded) != "PK\x03\x04" {
		t.Fatalf("office range data = %q, err = %v", decoded, err)
	}

	cases := []struct {
		query string
		code  int
	}{
		{"", http.StatusBadRequest},
		{"?path=", http.StatusBadRequest},
		{"?path=README.md&offset=0&length=10", http.StatusUnsupportedMediaType},
		{"?path=doc.pdf&offset=-1&length=10", http.StatusBadRequest},
		{"?path=doc.pdf&offset=bad&length=10", http.StatusBadRequest},
		{"?path=doc.pdf&offset=0&length=0", http.StatusBadRequest},
		{"?path=doc.pdf&offset=0&length=-5", http.StatusBadRequest},
		{"?path=doc.pdf&offset=0&length=4194305", http.StatusBadRequest},
		{"?path=missing.pdf&offset=0&length=10", http.StatusNotFound},
		{"?path=large.pdf&offset=0&length=10", http.StatusRequestEntityTooLarge},
	}
	for _, tc := range cases {
		status, body := adminDo(t, server, http.MethodGet, base+tc.query, nil)
		if status != tc.code {
			t.Errorf("GET %s = %d %s, want %d", tc.query, status, body, tc.code)
		}
	}

	req, err := http.NewRequest(http.MethodGet, server.URL+base+"?path=doc.pdf&offset=0&length=10", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if got := resp.Header.Get("Cache-Control"); !strings.Contains(got, "no-store") {
		t.Errorf("cache control = %q", got)
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("nosniff = %q", got)
	}

	_, offline, _ := newTestServer(t)
	status, body = adminDo(t, offline, http.MethodGet, base+"?path=doc.pdf&offset=0&length=10", nil)
	if status != http.StatusServiceUnavailable {
		t.Fatalf("offline range = %d %s", status, body)
	}
}

func TestPreviewRangePath(t *testing.T) {
	accepted := []string{
		"a.pdf", "A.PDF", "docs/deck.pptx", "book.xlsx", "macro.xlsm",
		"binary.xlsb", "old.xls", "sheet.ods", "slides.pptm", "show.ppsx",
		"template.potx", "template.potm", `dir\deck.PPTX`,
	}
	for _, path := range accepted {
		if !isPreviewRangePath(path) {
			t.Errorf("isPreviewRangePath(%q) = false, want true", path)
		}
	}
	rejected := []string{
		"", ".pdf", "README.md", "doc.doc", "slide.ppt", "a.pdfx",
		"dir.docx/README", "report.pdf/../README",
	}
	for _, path := range rejected {
		if isPreviewRangePath(path) {
			t.Errorf("isPreviewRangePath(%q) = true, want false", path)
		}
	}
}

func TestFileDownloadRoute(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	downloadData := bytes.Repeat([]byte("x"), int(protocol.MaxFileRangeBytes)+8)
	serverURL := server.URL
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodFileStat:
					var request protocol.FileStatParams
					if err := json.Unmarshal(params, &request); err != nil {
						return nil, err
					}
					switch request.Path {
					case "report.bin":
						return protocol.FileStatResult{
							Path: request.Path, Kind: "file",
							Size: int64(len(downloadData)), ETag: "sha256:report",
						}, nil
					case "empty.bin":
						return protocol.FileStatResult{Path: request.Path, Kind: "file", ETag: "sha256:empty"}, nil
					case "change.bin":
						return protocol.FileStatResult{
							Path: request.Path, Kind: "file",
							Size: int64(len(downloadData)), ETag: "sha256:report",
						}, nil
					case "huge.bin":
						return protocol.FileStatResult{
							Path: request.Path, Kind: "file",
							Size: protocol.MaxFileDownloadBytes + 1,
						}, nil
					case "folder":
						return protocol.FileStatResult{Path: request.Path, Kind: "directory"}, nil
					default:
						return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
					}
				case protocol.MethodFileRange:
					var request protocol.FileRangeParams
					if err := json.Unmarshal(params, &request); err != nil {
						return nil, err
					}
					end := request.Offset + request.Length
					if end > int64(len(downloadData)) {
						end = int64(len(downloadData))
					}
					chunk := downloadData[request.Offset:end]
					etag := "sha256:report"
					if request.Path == "change.bin" && request.Offset > 0 {
						etag = "sha256:changed"
					}
					return protocol.FileRangeResult{
						Path: request.Path, Offset: request.Offset,
						Length: int64(len(chunk)), Size: int64(len(downloadData)),
						EOF: end == int64(len(downloadData)), ETag: etag,
						DataB64: protocol.EncodeBase64(chunk),
					}, nil
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID, nil)
		if status == http.StatusOK && strings.Contains(string(body), `"online":true`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("host not online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}

	base := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/download"
	req, err := http.NewRequest(http.MethodGet, serverURL+base+"?path=report.bin", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("download = %d %v", resp.StatusCode, err)
	}
	if !bytes.Equal(data, downloadData) {
		t.Fatalf("download bytes = %d, want %d", len(data), len(downloadData))
	}
	if got := resp.Header.Get("Content-Type"); got != "application/octet-stream" {
		t.Errorf("content type = %q", got)
	}
	if got := resp.Header.Get("Content-Disposition"); !strings.Contains(got, "attachment") || !strings.Contains(got, "report.bin") {
		t.Errorf("content disposition = %q", got)
	}
	if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(downloadData)) {
		t.Errorf("content length = %q", got)
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("nosniff = %q", got)
	}
	if got := resp.Header.Get("Cache-Control"); !strings.Contains(got, "no-store") {
		t.Errorf("cache control = %q", got)
	}
	if got := resp.Header.Get("Content-Security-Policy"); !strings.Contains(got, "default-src 'none'") {
		t.Errorf("content security policy = %q", got)
	}
	if got := resp.Header.Get("Cross-Origin-Resource-Policy"); got != "same-origin" {
		t.Errorf("cross-origin resource policy = %q", got)
	}
	if got := resp.Header.Get("Referrer-Policy"); got != "no-referrer" {
		t.Errorf("referrer policy = %q", got)
	}

	req, err = http.NewRequest(http.MethodHead, serverURL+base+"?path=report.bin", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	headBody, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(headBody) != 0 {
		t.Fatalf("head download = %d, %d bytes", resp.StatusCode, len(headBody))
	}
	if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(downloadData)) {
		t.Errorf("head content length = %q", got)
	}

	status, body := adminDo(t, server, http.MethodGet, base+"?path=empty.bin", nil)
	if status != http.StatusOK || len(body) != 0 {
		t.Fatalf("empty download = %d %q", status, body)
	}

	cases := []struct {
		query string
		code  int
	}{
		{"", http.StatusBadRequest},
		{"?path=", http.StatusBadRequest},
		{"?path=folder", http.StatusBadRequest},
		{"?path=missing.bin", http.StatusNotFound},
		{"?path=huge.bin", http.StatusRequestEntityTooLarge},
	}
	for _, tc := range cases {
		status, body := adminDo(t, server, http.MethodGet, base+tc.query, nil)
		if status != tc.code {
			t.Errorf("GET %s = %d %s, want %d", tc.query, status, body, tc.code)
		}
	}

	// The source changing after the first chunk must abort the response rather
	// than append a mismatched payload to an already-streamed file.
	req, err = http.NewRequest(http.MethodGet, serverURL+base+"?path=change.bin", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, readErr := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("changed download = %d", resp.StatusCode)
	}
	if readErr == nil {
		t.Fatal("changed download returned a complete body")
	}

	req, err = http.NewRequest(http.MethodGet, serverURL+base+"?path=report.bin", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated download = %d", resp.StatusCode)
	}

	_, offline, _ := newTestServer(t)
	status, body = adminDo(t, offline, http.MethodGet, base+"?path=report.bin", nil)
	if status != http.StatusServiceUnavailable {
		t.Fatalf("offline download = %d %s", status, body)
	}
}

func TestFilePreviewRoute(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				if method != protocol.MethodFilePreview {
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
				var request protocol.FilePreviewParams
				if err := json.Unmarshal(params, &request); err != nil {
					return nil, err
				}
				switch request.Path {
				case "image.png":
					data := []byte("PNG-DATA")
					return protocol.FilePreviewResult{
						Path: request.Path, DataB64: protocol.EncodeBase64(data),
						Size: int64(len(data)), ETag: "sha256:image",
					}, nil
				case "large.png":
					return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file is too large")
				case "bad.png":
					return nil, protocol.Errorf(protocol.ErrUnsupportedMedia, "unsupported image type")
				default:
					return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID, nil)
		if status == http.StatusOK && strings.Contains(string(body), `"online":true`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("host not online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}

	base := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/preview"
	req, err := http.NewRequest(http.MethodGet, server.URL+base+"?path=image.png", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer admin_test")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(data) != "PNG-DATA" {
		t.Fatalf("preview = %d %s", resp.StatusCode, data)
	}
	if got := resp.Header.Get("Content-Type"); got != "image/png" {
		t.Errorf("content type = %q", got)
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("nosniff = %q", got)
	}
	if got := resp.Header.Get("Cache-Control"); !strings.Contains(got, "must-revalidate") {
		t.Errorf("cache control = %q", got)
	}

	cases := []struct {
		path string
		code int
	}{
		{base, http.StatusBadRequest},
		{base + "?path=README.md", http.StatusUnsupportedMediaType},
		{base + "?path=large.png", http.StatusRequestEntityTooLarge},
		{base + "?path=bad.png", http.StatusUnsupportedMediaType},
	}
	for _, tc := range cases {
		status, body := adminDo(t, server, http.MethodGet, tc.path, nil)
		if status != tc.code {
			t.Errorf("GET %s = %d %s, want %d", tc.path, status, body, tc.code)
		}
	}

	_, offline, _ := newTestServer(t)
	status, body := adminDo(t, offline, http.MethodGet, base+"?path=image.png", nil)
	if status != http.StatusServiceUnavailable {
		t.Fatalf("offline preview = %d %s", status, body)
	}
}

func TestAPIFallbacks(t *testing.T) {
	_, server, _ := newTestServer(t)
	for _, path := range []string{"/", "/assets/app.js"} {
		resp, err := http.Get(server.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("non-API path %s = %d %s", path, resp.StatusCode, data)
		}
	}
	resp, err := http.Get(server.URL + "/v1/not-a-route")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusNotFound || !strings.Contains(string(data), "not_found") {
		t.Fatalf("api fallback = %d %s", resp.StatusCode, data)
	}
}

func readWSFrame(t *testing.T, ws *websocket.Conn) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, data, err := ws.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var frame map[string]any
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatal(err)
	}
	return frame
}

func enrollHost(t *testing.T, server *httptest.Server) (string, string) {
	t.Helper()
	status, body := adminDo(t, server, http.MethodPost, "/v1/enrollment-tokens", nil)
	if status != http.StatusOK {
		t.Fatalf("create token: %d %s", status, body)
	}
	var token struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &token); err != nil {
		t.Fatal(err)
	}
	resp, err := http.Post(server.URL+"/v1/hosts/enroll", "application/json", mustJSON(t, map[string]string{
		"enrollmentToken": token.Token, "name": "host", "platform": "linux", "arch": "amd64", "version": "test",
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("enroll: %d %s", resp.StatusCode, data)
	}
	var enrolled struct {
		HostID    string `json:"hostId"`
		HostToken string `json:"hostToken"`
	}
	if err := json.Unmarshal(data, &enrolled); err != nil {
		t.Fatal(err)
	}
	return enrolled.HostID, enrolled.HostToken
}

func mustJSON(t *testing.T, value any) io.Reader {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(data)
}
