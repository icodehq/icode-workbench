package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestBotFileEndpointsForwardToHost(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	var (
		mu       sync.Mutex
		lists    []protocol.BotFileListParams
		reads    []protocol.BotFileReadParams
		previews []protocol.BotFilePreviewParams
	)
	png := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
		0x54, 0x78, 0xda, 0x63, 0x60, 0x60, 0x60, 0xf8,
		0x0f, 0x00, 0x01, 0x04, 0x01, 0x00, 0x18, 0xdd,
		0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
		0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodBotFileList:
					var request protocol.BotFileListParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					mu.Lock()
					lists = append(lists, request)
					mu.Unlock()
					if request.BotID == "missing" {
						return nil, protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
					}
					return protocol.FileListing{
						Path: request.Path,
						Entries: []protocol.FileEntry{{
							Name: "audit-pagination-rollout.md",
							Path: request.Path + "/audit-pagination-rollout.md",
							Kind: "file",
						}},
						Total: 1,
					}, nil
				case protocol.MethodBotFileRead:
					var request protocol.BotFileReadParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					mu.Lock()
					reads = append(reads, request)
					mu.Unlock()
					if request.Path == "notes/missing.md" {
						return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
					}
					return protocol.FileContent{
						Path: request.Path, Data: "# Rollout\n", Size: 10, ETag: "etag-1",
					}, nil
				case protocol.MethodBotFilePreview:
					var request protocol.BotFilePreviewParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					mu.Lock()
					previews = append(previews, request)
					mu.Unlock()
					return protocol.FilePreviewResult{
						Path: request.Path, DataB64: base64.StdEncoding.EncodeToString(png),
						Size: int64(len(png)), ETag: "etag-png",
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

	base := "/v1/hosts/" + hostID + "/bots"
	status, body := adminDo(t, server, http.MethodGet,
		base+"/bot_nova/files?path=notes&hideDotfiles=true&sort=name&direction=asc&limit=50", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"path":"notes/audit-pagination-rollout.md"`) {
		t.Fatalf("list bot files: %d %s", status, body)
	}
	mu.Lock()
	if len(lists) != 1 {
		t.Fatalf("list calls = %+v", lists)
	}
	list := lists[0]
	mu.Unlock()
	if list.BotID != "bot_nova" || list.Path != "notes" || !list.HideDotfiles || list.HideIgnored ||
		list.Sort != "name" || list.Direction != "asc" || list.Limit != 50 {
		t.Fatalf("list params = %+v", list)
	}

	status, body = adminDo(t, server, http.MethodGet, base+"/bot_nova/file?path=notes/audit-pagination-rollout.md", nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"data":"# Rollout\n"`) ||
		!strings.Contains(string(body), `"etag":"etag-1"`) {
		t.Fatalf("read bot file: %d %s", status, body)
	}
	mu.Lock()
	if len(reads) != 1 || reads[0].BotID != "bot_nova" || reads[0].Path != "notes/audit-pagination-rollout.md" {
		t.Fatalf("read calls = %+v", reads)
	}
	mu.Unlock()

	status, body = adminDo(t, server, http.MethodGet, base+"/bot_nova/file?path=notes/missing.md", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), `"path_not_found"`) {
		t.Fatalf("missing bot file: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodGet, base+"/missing/files", nil)
	if status != http.StatusNotFound || !strings.Contains(string(body), `"bot_not_found"`) {
		t.Fatalf("missing bot list: %d %s", status, body)
	}
	status, _ = adminDo(t, server, http.MethodGet, base+"/bot_nova/file", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("missing path read: %d", status)
	}
	status, _ = adminDo(t, server, http.MethodGet, base+"/bot_nova/files?sort=bogus", nil)
	if status != http.StatusBadRequest {
		t.Fatalf("invalid sort: %d", status)
	}

	status, body = adminDo(t, server, http.MethodGet, base+"/bot_nova/file/preview?path=image.png", nil)
	if status != http.StatusOK || string(body) != string(png) {
		t.Fatalf("preview bot image: %d (%d bytes)", status, len(body))
	}
	mu.Lock()
	if len(previews) != 1 || previews[0].BotID != "bot_nova" || previews[0].Path != "image.png" {
		t.Fatalf("preview calls = %+v", previews)
	}
	mu.Unlock()
	status, body = adminDo(t, server, http.MethodGet, base+"/bot_nova/file/preview?path=plan.md", nil)
	if status != http.StatusUnsupportedMediaType || !strings.Contains(string(body), `"unsupported_media"`) {
		t.Fatalf("preview non-image: %d %s", status, body)
	}
}
