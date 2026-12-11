package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type mediaHostCall struct {
	method string
	path   string
	offset int64
	length int64
}

type mediaHostRecorder struct {
	mu    sync.Mutex
	calls []mediaHostCall
}

func (recorder *mediaHostRecorder) add(call mediaHostCall) {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	recorder.calls = append(recorder.calls, call)
}

func (recorder *mediaHostRecorder) snapshot() []mediaHostCall {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	return append([]mediaHostCall(nil), recorder.calls...)
}

func (recorder *mediaHostRecorder) reset() {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	recorder.calls = nil
}

func mediaFixture(size int) []byte {
	data := make([]byte, size)
	for index := range data {
		data[index] = byte(index % 251)
	}
	return data
}

func waitMediaHostOnline(t *testing.T, server *httptest.Server, hostID string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, body := adminDo(t, server, http.MethodGet, "/v1/hosts/"+hostID, nil)
		if status == http.StatusOK && strings.Contains(string(body), `"online":true`) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("host did not become online: %d %s", status, body)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestFileMediaRoute(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	mediaData := mediaFixture(2*1024*1024 + 123)
	const mediaETag = "sha256:media"
	recorder := &mediaHostRecorder{}

	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodFileStat:
					var request protocol.FileStatParams
					if err := json.Unmarshal(params, &request); err != nil {
						return nil, err
					}
					recorder.add(mediaHostCall{method: method, path: request.Path})
					switch request.Path {
					case "clip.mp4", "CLIP.MP4", "change.mp4":
						return protocol.FileStatResult{
							Path: request.Path, Kind: "file",
							Size: int64(len(mediaData)), ETag: mediaETag,
						}, nil
					case "empty.mp4":
						return protocol.FileStatResult{
							Path: request.Path, Kind: "file", ETag: "sha256:empty",
						}, nil
					case "negative.mp4":
						return protocol.FileStatResult{
							Path: request.Path, Kind: "file", Size: -1,
						}, nil
					case "folder.mp4":
						return protocol.FileStatResult{Path: request.Path, Kind: "directory"}, nil
					default:
						return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
					}
				case protocol.MethodFileRange:
					var request protocol.FileRangeParams
					if err := json.Unmarshal(params, &request); err != nil {
						return nil, err
					}
					recorder.add(mediaHostCall{
						method: method, path: request.Path,
						offset: request.Offset, length: request.Length,
					})
					if request.Path == "empty.mp4" {
						return protocol.FileRangeResult{
							Path: request.Path, Offset: request.Offset, Size: 0,
							EOF: true, ETag: "sha256:empty",
						}, nil
					}
					end := request.Offset + request.Length
					if end > int64(len(mediaData)) {
						end = int64(len(mediaData))
					}
					etag := mediaETag
					if request.Path == "change.mp4" && request.Offset >= mediaRangeChunkBytes {
						etag = "sha256:changed"
					}
					chunk := mediaData[request.Offset:end]
					return protocol.FileRangeResult{
						Path: request.Path, Offset: request.Offset,
						Length: int64(len(chunk)), Size: int64(len(mediaData)),
						EOF: end == int64(len(mediaData)), ETag: etag,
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
	callCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(callCtx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	waitMediaHostOnline(t, server, hostID)

	base := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/media"
	do := func(method, query string, headers map[string]string) (*http.Response, []byte, error) {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+base+query, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer admin_test")
		for name, value := range headers {
			req.Header.Set(name, value)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		return resp, body, readErr
	}

	t.Run("unsupported type never touches the host", func(t *testing.T) {
		recorder.reset()
		resp, _, err := do(http.MethodGet, "?path=README.md", nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusUnsupportedMediaType {
			t.Fatalf("status = %d, want 415", resp.StatusCode)
		}
		if calls := recorder.snapshot(); len(calls) != 0 {
			t.Fatalf("host calls = %v, want none", calls)
		}
	})

	t.Run("rejects invalid paths", func(t *testing.T) {
		resp, _, _ := do(http.MethodGet, "", nil)
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("empty path = %d, want 400", resp.StatusCode)
		}
		resp, _, _ = do(http.MethodGet, "?path=a%00b.mp4", nil)
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("control path = %d, want 400", resp.StatusCode)
		}
		resp, _, _ = do(http.MethodGet, "?path=folder.mp4", nil)
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("directory = %d, want 400", resp.StatusCode)
		}
		resp, _, _ = do(http.MethodGet, "?path=negative.mp4", nil)
		if resp.StatusCode != http.StatusBadGateway {
			t.Fatalf("negative size = %d, want 502", resp.StatusCode)
		}
		resp, _, _ = do(http.MethodGet, "?path=missing.mp4", nil)
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("missing = %d, want 404", resp.StatusCode)
		}
	})

	t.Run("serves the full file with media headers", func(t *testing.T) {
		recorder.reset()
		resp, body, err := do(http.MethodGet, "?path=clip.mp4", nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		if !bytes.Equal(body, mediaData) {
			t.Fatalf("body = %d bytes, want %d", len(body), len(mediaData))
		}
		headers := map[string]string{
			"Content-Type":                 "video/mp4",
			"Cache-Control":                "private, no-store",
			"X-Content-Type-Options":       "nosniff",
			"Referrer-Policy":              "no-referrer",
			"Content-Security-Policy":      "default-src 'none'; sandbox",
			"Cross-Origin-Resource-Policy": "same-origin",
			"Accept-Ranges":                "bytes",
			"ETag":                         `"sha256:media"`,
		}
		for name, want := range headers {
			if got := resp.Header.Get(name); got != want {
				t.Errorf("%s = %q, want %q", name, got, want)
			}
		}
		if got := resp.Header.Get("Content-Disposition"); !strings.Contains(got, "inline") ||
			!strings.Contains(got, "clip.mp4") {
			t.Errorf("Content-Disposition = %q", got)
		}
		if got := resp.Header.Get("Content-Length"); got != "2097275" {
			t.Errorf("Content-Length = %q", got)
		}
		calls := recorder.snapshot()
		var lengths []int64
		for _, call := range calls {
			if call.method == protocol.MethodFileRange {
				lengths = append(lengths, call.length)
			}
		}
		wantLengths := []int64{mediaRangeChunkBytes, mediaRangeChunkBytes, 123}
		if len(lengths) != len(wantLengths) {
			t.Fatalf("range reads = %v, want %v", lengths, wantLengths)
		}
		for index, want := range wantLengths {
			if lengths[index] != want {
				t.Fatalf("range reads = %v, want %v", lengths, wantLengths)
			}
		}
	})

	t.Run("supports bounded, open, suffix, and clamped ranges", func(t *testing.T) {
		size := int64(len(mediaData))
		cases := []struct {
			name         string
			header       string
			wantStatus   int
			start, end   int64
			contentRange string
		}{
			{"bounded", "bytes=0-1023", http.StatusPartialContent, 0, 1023,
				"bytes 0-1023/" + strconv.FormatInt(size, 10)},
			{"open", "bytes=" + strconv.FormatInt(size-2048, 10) + "-",
				http.StatusPartialContent, size - 2048, size - 1,
				"bytes " + strconv.FormatInt(size-2048, 10) + "-" + strconv.FormatInt(size-1, 10) + "/" + strconv.FormatInt(size, 10)},
			{"suffix", "bytes=-1024", http.StatusPartialContent, size - 1024, size - 1,
				"bytes " + strconv.FormatInt(size-1024, 10) + "-" + strconv.FormatInt(size-1, 10) + "/" + strconv.FormatInt(size, 10)},
			{"clamped", "bytes=0-999999999", http.StatusPartialContent, 0, size - 1,
				"bytes 0-" + strconv.FormatInt(size-1, 10) + "/" + strconv.FormatInt(size, 10)},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				resp, body, err := do(http.MethodGet, "?path=clip.mp4", map[string]string{"Range": tc.header})
				if err != nil {
					t.Fatal(err)
				}
				if resp.StatusCode != tc.wantStatus {
					t.Fatalf("status = %d, want %d", resp.StatusCode, tc.wantStatus)
				}
				if got := resp.Header.Get("Content-Range"); got != tc.contentRange {
					t.Errorf("Content-Range = %q, want %q", got, tc.contentRange)
				}
				want := mediaData[tc.start : tc.end+1]
				if !bytes.Equal(body, want) {
					t.Errorf("body = %d bytes, want %d", len(body), len(want))
				}
			})
		}
	})

	t.Run("rejects unsatisfiable and malformed ranges", func(t *testing.T) {
		size := int64(len(mediaData))
		resp, _, _ := do(http.MethodGet, "?path=clip.mp4", map[string]string{
			"Range": "bytes=" + strconv.FormatInt(size, 10) + "-",
		})
		if resp.StatusCode != http.StatusRequestedRangeNotSatisfiable {
			t.Fatalf("beyond EOF = %d, want 416", resp.StatusCode)
		}
		if got := resp.Header.Get("Content-Range"); got != "bytes */"+strconv.FormatInt(size, 10) {
			t.Errorf("Content-Range = %q", got)
		}
		resp, _, _ = do(http.MethodGet, "?path=clip.mp4", map[string]string{"Range": "bytes=nope"})
		if resp.StatusCode != http.StatusRequestedRangeNotSatisfiable {
			t.Fatalf("malformed = %d, want 416", resp.StatusCode)
		}
	})

	t.Run("supports multiple ranges", func(t *testing.T) {
		resp, body, err := do(http.MethodGet, "?path=clip.mp4", map[string]string{
			"Range": "bytes=0-1,4-5",
		})
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusPartialContent {
			t.Fatalf("status = %d, want 206", resp.StatusCode)
		}
		if got := resp.Header.Get("Content-Type"); !strings.HasPrefix(got, "multipart/byteranges") {
			t.Fatalf("Content-Type = %q", got)
		}
		if !bytes.Contains(body, mediaData[0:2]) || !bytes.Contains(body, mediaData[4:6]) {
			t.Fatalf("multipart body missing range bytes")
		}
	})

	t.Run("handles empty files and HEAD", func(t *testing.T) {
		resp, body, _ := do(http.MethodGet, "?path=empty.mp4", nil)
		if resp.StatusCode != http.StatusOK || len(body) != 0 {
			t.Fatalf("empty = %d, %d bytes", resp.StatusCode, len(body))
		}
		resp, body, _ = do(http.MethodGet, "?path=empty.mp4", map[string]string{"Range": "bytes=0-"})
		if resp.StatusCode != http.StatusOK || len(body) != 0 {
			t.Fatalf("empty range = %d, %d bytes", resp.StatusCode, len(body))
		}

		recorder.reset()
		resp, body, _ = do(http.MethodHead, "?path=clip.mp4", nil)
		if resp.StatusCode != http.StatusOK || len(body) != 0 {
			t.Fatalf("HEAD = %d, %d bytes", resp.StatusCode, len(body))
		}
		if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(mediaData)) {
			t.Errorf("HEAD Content-Length = %q", got)
		}
		for _, call := range recorder.snapshot() {
			if call.method == protocol.MethodFileRange {
				t.Fatalf("HEAD read host ranges: %v", call)
			}
		}

		resp, body, _ = do(http.MethodHead, "?path=clip.mp4", map[string]string{"Range": "bytes=0-3"})
		if resp.StatusCode != http.StatusPartialContent || len(body) != 0 {
			t.Fatalf("HEAD range = %d, %d bytes", resp.StatusCode, len(body))
		}
		if got := resp.Header.Get("Content-Range"); !strings.HasPrefix(got, "bytes 0-3/") {
			t.Errorf("HEAD Content-Range = %q", got)
		}
	})

	t.Run("honors If-Range with the ETag", func(t *testing.T) {
		resp, body, _ := do(http.MethodGet, "?path=clip.mp4", map[string]string{
			"Range": "bytes=0-3", "If-Range": `"sha256:media"`,
		})
		if resp.StatusCode != http.StatusPartialContent || len(body) != 4 {
			t.Fatalf("matching If-Range = %d, %d bytes", resp.StatusCode, len(body))
		}
		resp, body, _ = do(http.MethodGet, "?path=clip.mp4", map[string]string{
			"Range": "bytes=0-3", "If-Range": `"sha256:other"`,
		})
		if resp.StatusCode != http.StatusOK || len(body) != len(mediaData) {
			t.Fatalf("stale If-Range = %d, %d bytes", resp.StatusCode, len(body))
		}
	})

	t.Run("accepts uppercase extensions", func(t *testing.T) {
		resp, body, _ := do(http.MethodGet, "?path=CLIP.MP4", nil)
		if resp.StatusCode != http.StatusOK || len(body) != len(mediaData) {
			t.Fatalf("uppercase = %d, %d bytes", resp.StatusCode, len(body))
		}
	})

	t.Run("truncates when the source changes mid-stream", func(t *testing.T) {
		resp, body, readErr := do(http.MethodGet, "?path=change.mp4", nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		if readErr == nil {
			t.Fatal("expected a truncated response")
		}
		if len(body) >= len(mediaData) {
			t.Fatalf("body = %d bytes, want a truncated prefix", len(body))
		}
	})

	t.Run("requires auth and an online host", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodGet, server.URL+base+"?path=clip.mp4", nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unauthenticated = %d, want 401", resp.StatusCode)
		}

		_, offline, _ := newTestServer(t)
		status, _ := adminDo(t, offline, http.MethodGet, base+"?path=clip.mp4", nil)
		if status != http.StatusServiceUnavailable {
			t.Fatalf("offline = %d, want 503", status)
		}
	})
}
