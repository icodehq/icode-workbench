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

func TestFileIndexRouteForwardsFiltersAndValidation(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	var (
		captured protocol.FileIndexParams
		calls    int
	)
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				if method != protocol.MethodFileIndex {
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
				calls++
				if err := json.Unmarshal(params, &captured); err != nil {
					return nil, err
				}
				return protocol.FileIndexResult{
					Paths: []string{"src/components/Button.tsx"}, Total: 3,
					Truncated: true, IndexTruncated: true, Filtered: true,
					Revision: "rev-1", BuiltAt: 42,
				}, nil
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

	path := "/v1/hosts/" + hostID + "/worktrees/wt_1/file-index?hideIgnored=true&hideDotfiles=true&q=button&scope=src&limit=50&force=true"
	status, body := adminDo(t, server, http.MethodGet, path, nil)
	if status != http.StatusOK {
		t.Fatalf("file-index = %d %s", status, body)
	}
	if captured.WorktreeID != "wt_1" || !captured.HideIgnored || !captured.HideDotfiles ||
		captured.Query != "button" || captured.Scope != "src" || captured.Limit != 50 || !captured.Force {
		t.Fatalf("captured params = %+v", captured)
	}
	var result protocol.FileIndexResult
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatalf("decode: %v (%s)", err, body)
	}
	if len(result.Paths) != 1 || result.Total != 3 || !result.Filtered || !result.Truncated ||
		!result.IndexTruncated || result.Revision != "rev-1" || result.BuiltAt != 42 {
		t.Fatalf("result = %+v", result)
	}

	before := calls
	status, _ = adminDo(t, server, http.MethodGet,
		"/v1/hosts/"+hostID+"/worktrees/wt_1/file-index?limit=-1", nil)
	if status != http.StatusBadRequest || calls != before {
		t.Fatalf("invalid limit = %d calls=%d", status, calls)
	}
}
