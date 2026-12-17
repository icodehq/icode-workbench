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

func TestShellSessionCwdRoute(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	created := make(chan protocol.SessionCreateParams, 4)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				if method != protocol.MethodSessionCreate {
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
				var request protocol.SessionCreateParams
				if err := protocol.Decode(params, &request); err != nil {
					return nil, err
				}
				created <- request
				return protocol.SessionLaunchResult{Session: protocol.SessionSnapshot{
					ID: "ses_shell", WorktreeID: request.WorktreeID, Title: request.Title,
					Kind: request.Kind, Harness: request.Harness, Cwd: request.Cwd,
				}}, nil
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

	status, body := adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/worktrees/wt_1/sessions",
		map[string]any{"harness": "shell", "cwd": "src/ui"})
	if status != http.StatusOK {
		t.Fatalf("create shell = %d %s", status, body)
	}
	var launch protocol.SessionLaunchResult
	if err := json.Unmarshal(body, &launch); err != nil {
		t.Fatal(err)
	}
	if launch.Session.Cwd != "src/ui" || launch.Session.Harness != "shell" {
		t.Fatalf("launch = %+v", launch.Session)
	}
	select {
	case request := <-created:
		if request.Harness != "shell" || request.Cwd != "src/ui" || request.Kind != "terminal" {
			t.Fatalf("create params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("shell create was not forwarded")
	}

	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/worktrees/wt_1/sessions",
		map[string]any{"harness": "claude", "cwd": "src/ui"})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "invalid_request") {
		t.Fatalf("agent cwd create = %d %s", status, body)
	}
	select {
	case request := <-created:
		t.Fatalf("invalid cwd create reached host: %+v", request)
	default:
	}
}
