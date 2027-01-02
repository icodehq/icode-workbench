package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type repoUpdateHost struct {
	mu       sync.Mutex
	calls    int
	last     protocol.RepoUpdateParams
	updateFn func(protocol.RepoUpdateParams) (any, error)
}

func (h *repoUpdateHost) handle(_ context.Context, method string, params json.RawMessage) (any, error) {
	if method != protocol.MethodRepoUpdate {
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
	var request protocol.RepoUpdateParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid repository request")
	}
	h.mu.Lock()
	h.calls++
	h.last = request
	h.mu.Unlock()
	return h.updateFn(request)
}

func (h *repoUpdateHost) callCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.calls
}

func (h *repoUpdateHost) lastParams() protocol.RepoUpdateParams {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.last
}

func connectRepoUpdateHost(
	t *testing.T,
	server *httptest.Server,
	app *Server,
	capabilities string,
	updateFn func(protocol.RepoUpdateParams) (any, error),
) (string, *repoUpdateHost) {
	t.Helper()
	hostID, hostToken := enrollHost(t, server)
	fake := &repoUpdateHost{updateFn: updateFn}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{Handler: fake.handle})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.CloseNow)
	hello := protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID, HostVersion: "test",
	}
	if capabilities != "" {
		hello.Capabilities = json.RawMessage(capabilities)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, hello, nil); err != nil {
		t.Fatalf("hello: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !app.hosts.IsOnline(hostID) {
		if time.Now().After(deadline) {
			t.Fatal("host never marked online")
		}
		time.Sleep(10 * time.Millisecond)
	}
	return hostID, fake
}

func baseRepoUpdateSnapshot() protocol.RepoSnapshot {
	return protocol.RepoSnapshot{
		ID: "repo_1", Path: "/repo", Name: "atlas", DefaultBranch: "main", Available: true,
	}
}

func echoRepoUpdate(request protocol.RepoUpdateParams) (any, error) {
	repo := baseRepoUpdateSnapshot()
	if request.Name != nil {
		repo.Name = strings.TrimSpace(*request.Name)
	}
	if request.DefaultBranch != nil {
		repo.DefaultBranch = strings.TrimSpace(*request.DefaultBranch)
	}
	return repo, nil
}

func TestRepoUpdateAPIPartialUpdates(t *testing.T) {
	app, server, _ := newTestServer(t)
	hostID, fake := connectRepoUpdateHost(t, server, app,
		`{"sessionOwner":true,"protocolRange":true,"repoDefaultBranch":true}`, echoRepoUpdate)

	cases := []struct {
		name       string
		body       map[string]any
		wantName   string
		wantBranch string
	}{
		{"old client name only", map[string]any{"name": "renamed"}, "renamed", "main"},
		{"default branch only", map[string]any{"defaultBranch": "feature"}, "atlas", "feature"},
		{"both fields", map[string]any{"name": "renamed", "defaultBranch": "feature"}, "renamed", "feature"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			before := fake.callCount()
			status, body := adminDo(t, server, http.MethodPatch,
				"/v1/hosts/"+hostID+"/repos/repo_1", tc.body)
			if status != http.StatusOK {
				t.Fatalf("PATCH = %d %s", status, body)
			}
			var response struct {
				Repo protocol.RepoSnapshot `json:"repo"`
			}
			if err := json.Unmarshal(body, &response); err != nil {
				t.Fatal(err)
			}
			if response.Repo.Name != tc.wantName || response.Repo.DefaultBranch != tc.wantBranch {
				t.Fatalf("repo = %+v", response.Repo)
			}
			if fake.callCount() != before+1 {
				t.Fatalf("host calls = %d, want %d", fake.callCount(), before+1)
			}
			received := fake.lastParams()
			if received.RepoID != "repo_1" {
				t.Fatalf("host repoId = %q", received.RepoID)
			}
			_, sentName := tc.body["name"]
			if (received.Name != nil) != sentName {
				t.Fatalf("host name = %v, body sent name = %v", received.Name, sentName)
			}
			_, sentBranch := tc.body["defaultBranch"]
			if (received.DefaultBranch != nil) != sentBranch {
				t.Fatalf("host defaultBranch = %v, body sent = %v", received.DefaultBranch, sentBranch)
			}
		})
	}
}

func TestRepoUpdateAPIValidationAndErrorMapping(t *testing.T) {
	app, server, _ := newTestServer(t)
	updateErr := error(nil)
	hostID, fake := connectRepoUpdateHost(t, server, app,
		`{"sessionOwner":true,"protocolRange":true,"repoDefaultBranch":true}`,
		func(request protocol.RepoUpdateParams) (any, error) {
			if updateErr != nil {
				return nil, updateErr
			}
			return echoRepoUpdate(request)
		})

	status, body := adminDo(t, server, http.MethodPatch, "/v1/hosts/"+hostID+"/repos/repo_1", map[string]any{})
	if status != http.StatusBadRequest || !strings.Contains(string(body), protocol.ErrInvalidRequest) {
		t.Fatalf("empty patch = %d %s", status, body)
	}
	if fake.callCount() != 0 {
		t.Fatalf("host called for empty patch: %d", fake.callCount())
	}

	cases := []struct {
		name       string
		body       map[string]any
		hostErr    error
		wantStatus int
		wantCode   string
	}{
		{
			"invalid name", map[string]any{"name": "   "},
			protocol.Errorf(protocol.ErrInvalidRequest, "repository name is required"),
			http.StatusBadRequest, protocol.ErrInvalidRequest,
		},
		{
			"empty default branch", map[string]any{"defaultBranch": "  "},
			protocol.Errorf(protocol.ErrInvalidRequest, "default branch is required"),
			http.StatusBadRequest, protocol.ErrInvalidRequest,
		},
		{
			"missing branch", map[string]any{"defaultBranch": "missing"},
			protocol.Errorf(protocol.ErrBranchNotFound, "branch not found"),
			http.StatusBadRequest, protocol.ErrBranchNotFound,
		},
		{
			"missing repository", map[string]any{"name": "renamed"},
			protocol.Errorf(protocol.ErrRepoNotFound, "repository not found"),
			http.StatusNotFound, protocol.ErrRepoNotFound,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			updateErr = tc.hostErr
			status, body := adminDo(t, server, http.MethodPatch,
				"/v1/hosts/"+hostID+"/repos/repo_1", tc.body)
			if status != tc.wantStatus || !strings.Contains(string(body), tc.wantCode) {
				t.Fatalf("PATCH = %d %s, want %d %s", status, body, tc.wantStatus, tc.wantCode)
			}
		})
	}
}

func TestRepoUpdateAPIOldHostCompatibility(t *testing.T) {
	t.Run("range-capable old host rejects default branch before calling", func(t *testing.T) {
		app, server, _ := newTestServer(t)
		hostID, fake := connectRepoUpdateHost(t, server, app,
			`{"sessionOwner":true,"protocolRange":true}`, echoRepoUpdate)

		status, body := adminDo(t, server, http.MethodPatch,
			"/v1/hosts/"+hostID+"/repos/repo_1", map[string]any{"defaultBranch": "feature"})
		if status != http.StatusBadGateway || !strings.Contains(string(body), protocol.ErrHostUnsupported) {
			t.Fatalf("PATCH default branch = %d %s", status, body)
		}
		if fake.callCount() != 0 {
			t.Fatalf("old host called: %d", fake.callCount())
		}

		// Name-only requests from old clients still work.
		status, body = adminDo(t, server, http.MethodPatch,
			"/v1/hosts/"+hostID+"/repos/repo_1", map[string]any{"name": "renamed"})
		if status != http.StatusOK || !strings.Contains(string(body), `"renamed"`) {
			t.Fatalf("name-only PATCH = %d %s", status, body)
		}
		if fake.callCount() != 1 {
			t.Fatalf("name-only host calls = %d", fake.callCount())
		}
	})

	t.Run("stale response fails instead of reporting success", func(t *testing.T) {
		app, server, _ := newTestServer(t)
		hostID, _ := connectRepoUpdateHost(t, server, app, "",
			func(request protocol.RepoUpdateParams) (any, error) {
				repo := baseRepoUpdateSnapshot()
				if request.Name != nil {
					repo.Name = *request.Name
				}
				// Simulates an old host that ignored defaultBranch.
				return repo, nil
			})

		status, body := adminDo(t, server, http.MethodPatch,
			"/v1/hosts/"+hostID+"/repos/repo_1", map[string]any{"defaultBranch": "feature"})
		if status != http.StatusBadGateway || !strings.Contains(string(body), protocol.ErrHostUnsupported) {
			t.Fatalf("stale response = %d %s", status, body)
		}

		status, body = adminDo(t, server, http.MethodPatch,
			"/v1/hosts/"+hostID+"/repos/repo_1",
			map[string]any{"name": "renamed", "defaultBranch": "feature"})
		if status != http.StatusBadGateway || !strings.Contains(string(body), protocol.ErrHostUnsupported) {
			t.Fatalf("partial stale response = %d %s", status, body)
		}
	})

	t.Run("response verification accepts hosts without capability map", func(t *testing.T) {
		app, server, _ := newTestServer(t)
		hostID, _ := connectRepoUpdateHost(t, server, app, "", echoRepoUpdate)

		status, body := adminDo(t, server, http.MethodPatch,
			"/v1/hosts/"+hostID+"/repos/repo_1", map[string]any{"defaultBranch": "feature"})
		if status != http.StatusOK || !strings.Contains(string(body), `"defaultBranch":"feature"`) {
			t.Fatalf("PATCH = %d %s", status, body)
		}
	})
}
