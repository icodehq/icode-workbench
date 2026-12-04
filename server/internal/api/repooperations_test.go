package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestRepoOperationWebSocket(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	var hostConn atomic.Pointer[protocol.Conn]
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodRepoInit:
					var request protocol.RepoInitParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, protocol.InvalidParamsError("bad init request")
					}
					snapshot := protocol.RepoSnapshot{
						ID: "repo_1", Path: request.Path, Name: "repo",
						DefaultBranch: "main", Available: true,
						Preparation: &protocol.RepoPreparationSnapshot{
							State: "preparing", Phase: "queued", Attempts: 1,
						},
					}
					go func() {
						host := hostConn.Load()
						if host == nil {
							return
						}
						_ = host.SendStream(context.Background(), request.StreamID,
							protocol.StreamRepoProgress, protocol.RepoProgress{
								Phase: "staging", Detail: "Staging files",
							})
						_ = host.SendStream(context.Background(), request.StreamID,
							protocol.StreamRepoDone, protocol.RepoOperationStatus{
								StreamID: request.StreamID, Operation: "init", State: "done",
								Repository: &snapshot, Path: request.Path, Initialized: true,
							})
					}()
					return protocol.RepoOperationAccepted{
						StreamID: request.StreamID, Repository: &snapshot,
					}, nil
				case protocol.MethodRepoOperationStatus:
					return protocol.RepoOperationStatus{
						StreamID: "op", Operation: "init", State: "done", Initialized: true,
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
	hostConn.Store(conn)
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

	status, body := adminDo(t, server, http.MethodPost, "/v1/ws-tickets", map[string]string{
		"purpose": "repo", "hostId": hostID,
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

	socketURL := "ws" + strings.TrimPrefix(server.URL, "http") +
		"/v1/hosts/" + hostID + "/repo-operations/ws?ticket=" + url.QueryEscape(ticket.Ticket)
	socket, _, err := websocket.Dial(context.Background(), socketURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer socket.CloseNow()

	ready := readWSFrame(t, socket)
	if ready["type"] != "ready" {
		t.Fatalf("ready frame = %v", ready)
	}
	if err := socket.Write(ctx, websocket.MessageText, []byte(
		`{"type":"start","operation":"init","path":"/home/u/project"}`,
	)); err != nil {
		t.Fatal(err)
	}
	started := readWSFrame(t, socket)
	if started["type"] != "started" {
		t.Fatalf("started frame = %v", started)
	}
	progress := readWSFrame(t, socket)
	if progress["type"] != "progress" || progress["phase"] != "staging" {
		t.Fatalf("progress frame = %v", progress)
	}
	done := readWSFrame(t, socket)
	if done["type"] != "done" {
		t.Fatalf("done frame = %v", done)
	}
	repository, ok := done["repository"].(map[string]any)
	if !ok || repository["id"] != "repo_1" {
		t.Fatalf("done repository = %v", done["repository"])
	}
}
