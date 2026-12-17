package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestFileUploadRoutes(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	var (
		begin      protocol.FileUploadBeginParams
		chunk      protocol.FileUploadChunkParams
		chunkBytes []byte
		completed  protocol.FileUploadCompleteParams
		aborted    protocol.FileUploadAbortParams
		chunkCalls int
	)
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodFileUploadBegin:
					if err := json.Unmarshal(params, &begin); err != nil {
						return nil, err
					}
					return protocol.FileUploadBeginResult{
						UploadID: "up_1", ChunkSize: protocol.MaxUploadChunkBytes,
					}, nil
				case protocol.MethodFileUploadChunk:
					chunkCalls++
					if err := json.Unmarshal(params, &chunk); err != nil {
						return nil, err
					}
					decoded, err := protocol.DecodeBase64(chunk.Data, protocol.MaxUploadChunkBytes)
					if err != nil {
						return nil, err
					}
					chunkBytes = decoded
					if chunk.Offset == 99 {
						return nil, protocol.ErrorfWithDetails(
							protocol.ErrUploadOffset,
							"upload offset mismatch",
							map[string]any{"received": int64(5)},
						)
					}
					return protocol.FileUploadChunkResult{Received: chunk.Offset + int64(len(decoded))}, nil
				case protocol.MethodFileUploadComplete:
					if err := json.Unmarshal(params, &completed); err != nil {
						return nil, err
					}
					return protocol.FileUploadCompleteResult{
						Path: "docs/a.txt", Renamed: true, Size: 5,
					}, nil
				case protocol.MethodFileUploadAbort:
					if err := json.Unmarshal(params, &aborted); err != nil {
						return nil, err
					}
					return map[string]any{"ok": true}, nil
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

	base := "/v1/hosts/" + hostID + "/worktrees/wt_1/files/uploads"
	status, body := adminDo(t, server, http.MethodPost, base, map[string]any{
		"directory": "docs", "name": "a.txt", "size": 5,
	})
	if status != http.StatusOK {
		t.Fatalf("begin = %d %s", status, body)
	}
	if begin.Directory != "docs" || begin.Name != "a.txt" || begin.Size != 5 || begin.WorktreeID != "wt_1" {
		t.Fatalf("begin params = %+v", begin)
	}
	var begun protocol.FileUploadBeginResult
	if err := json.Unmarshal(body, &begun); err != nil || begun.UploadID != "up_1" {
		t.Fatalf("begin response = %s, %v", body, err)
	}

	rawDo := func(method, path string, data []byte) (int, []byte) {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+path, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer admin_test")
		if data != nil {
			req.Header.Set("Content-Type", "application/octet-stream")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, out
	}

	status, body = rawDo(http.MethodPut, base+"/up_1/chunks?offset=0", []byte("hello"))
	if status != http.StatusOK || !strings.Contains(string(body), `"received":5`) {
		t.Fatalf("chunk = %d %s", status, body)
	}
	if string(chunkBytes) != "hello" || chunk.UploadID != "up_1" || chunk.Offset != 0 || chunk.WorktreeID != "wt_1" {
		t.Fatalf("chunk params = %+v data=%q", chunk, chunkBytes)
	}

	callsBefore := chunkCalls
	status, body = rawDo(http.MethodPut, base+"/up_1/chunks?offset=0", make([]byte, protocol.MaxUploadChunkBytes+1))
	if status != http.StatusRequestEntityTooLarge || chunkCalls != callsBefore {
		t.Fatalf("oversized chunk = %d %s (calls %d)", status, body, chunkCalls)
	}
	status, _ = rawDo(http.MethodPut, base+"/up_1/chunks?offset=-1", []byte("x"))
	if status != http.StatusBadRequest {
		t.Fatalf("negative offset = %d", status)
	}
	status, body = rawDo(http.MethodPut, base+"/up_1/chunks?offset=99", []byte("x"))
	if status != http.StatusConflict || !strings.Contains(string(body), `"upload_offset"`) ||
		!strings.Contains(string(body), `"received":5`) {
		t.Fatalf("offset mismatch = %d %s", status, body)
	}

	status, body = adminDo(t, server, http.MethodPost, base+"/up_1/complete", nil)
	if status != http.StatusOK {
		t.Fatalf("complete = %d %s", status, body)
	}
	var result protocol.FileUploadCompleteResult
	if err := json.Unmarshal(body, &result); err != nil || result.Path != "docs/a.txt" || !result.Renamed || completed.UploadID != "up_1" {
		t.Fatalf("complete result = %s, %+v, err=%v", body, result, err)
	}
	status, body = adminDo(t, server, http.MethodDelete, base+"/up_1", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"ok":true`) || aborted.UploadID != "up_1" {
		t.Fatalf("abort = %d %s params=%+v", status, body, aborted)
	}
}
