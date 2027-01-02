package host

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func repoUpdatePtr(value string) *string { return &value }

func TestRepoUpdateHandlerForwardsPartialUpdates(t *testing.T) {
	cases := []struct {
		name     string
		params   string
		wantName *string
		wantRef  *string
	}{
		{
			name:     "old name-only payload",
			params:   `{"repoId":"repo_1","name":"renamed"}`,
			wantName: repoUpdatePtr("renamed"),
		},
		{
			name:    "default branch only",
			params:  `{"repoId":"repo_1","defaultBranch":"feature"}`,
			wantRef: repoUpdatePtr("feature"),
		},
		{
			name:     "both fields",
			params:   `{"repoId":"repo_1","name":"renamed","defaultBranch":"feature"}`,
			wantName: repoUpdatePtr("renamed"),
			wantRef:  repoUpdatePtr("feature"),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotID string
			var gotReq workspace.UpdateRepositoryRequest
			backend := &fakeBackend{
				updateRepoFn: func(_ context.Context, id string, req workspace.UpdateRepositoryRequest) (workspace.Repository, error) {
					gotID = id
					gotReq = req
					name, branch := "repo", "main"
					if req.Name != nil {
						name = *req.Name
					}
					if req.DefaultBranch != nil {
						branch = *req.DefaultBranch
					}
					return workspace.Repository{
						ID: id, Path: "/repo", Name: name, DefaultBranch: branch, Available: true,
					}, nil
				},
			}
			agent := &Agent{backend: backend, logger: slog.New(slog.DiscardHandler)}
			result, err := agent.handleRequest(
				context.Background(), protocol.MethodRepoUpdate, json.RawMessage(tc.params),
			)
			if err != nil {
				t.Fatalf("repo.update: %v", err)
			}
			if gotID != "repo_1" {
				t.Fatalf("repository id = %q", gotID)
			}
			if (gotReq.Name == nil) != (tc.wantName == nil) || (gotReq.Name != nil && *gotReq.Name != *tc.wantName) {
				t.Fatalf("request name = %v, want %v", gotReq.Name, tc.wantName)
			}
			if (gotReq.DefaultBranch == nil) != (tc.wantRef == nil) ||
				(gotReq.DefaultBranch != nil && *gotReq.DefaultBranch != *tc.wantRef) {
				t.Fatalf("request default branch = %v, want %v", gotReq.DefaultBranch, tc.wantRef)
			}
			snapshot, ok := result.(protocol.RepoSnapshot)
			if !ok {
				t.Fatalf("result = %#v", result)
			}
			if tc.wantName != nil && snapshot.Name != *tc.wantName {
				t.Fatalf("snapshot name = %q", snapshot.Name)
			}
			if tc.wantRef != nil && snapshot.DefaultBranch != *tc.wantRef {
				t.Fatalf("snapshot default branch = %q", snapshot.DefaultBranch)
			}
		})
	}
}

func TestRepoUpdateHandlerRejectsMissingFieldsAndMapsErrors(t *testing.T) {
	called := false
	backend := &fakeBackend{
		updateRepoFn: func(context.Context, string, workspace.UpdateRepositoryRequest) (workspace.Repository, error) {
			called = true
			return workspace.Repository{}, workspace.ErrBranchNotFound
		},
	}
	agent := &Agent{backend: backend, logger: slog.New(slog.DiscardHandler)}

	_, err := agent.handleRequest(
		context.Background(), protocol.MethodRepoUpdate, json.RawMessage(`{"repoId":"repo_1"}`),
	)
	if rpc := rpcErrorOf(t, err); rpc.Data.Code != protocol.ErrInvalidRequest {
		t.Fatalf("missing fields error code = %q", rpc.Data.Code)
	}
	if called {
		t.Fatal("backend called without a field to update")
	}

	_, err = agent.handleRequest(
		context.Background(), protocol.MethodRepoUpdate,
		json.RawMessage(`{"repoId":"repo_1","defaultBranch":"missing"}`),
	)
	if rpc := rpcErrorOf(t, err); rpc.Data.Code != protocol.ErrBranchNotFound {
		t.Fatalf("branch error code = %q", rpc.Data.Code)
	}

	var rpcErr *protocol.RPCError
	if errors.As(err, &rpcErr) && rpcErr.Data != nil && rpcErr.Data.Code != protocol.ErrBranchNotFound {
		t.Fatalf("unexpected error = %v", err)
	}
}

func TestHostCapabilitiesAdvertiseRepoDefaultBranch(t *testing.T) {
	agent := &Agent{opts: Options{DataDir: t.TempDir()}}
	if caps := agent.hostCapabilitiesJSON(); !containsJSONBool(caps, "repoDefaultBranch", true) {
		t.Fatalf("capabilities = %s", caps)
	}
}
