package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type htmlPreviewHostCall struct {
	method string
	path   string
	offset int64
	length int64
}

type htmlPreviewHost struct {
	mu           sync.Mutex
	files        map[string][]byte
	sizes        map[string]int64
	resolved     map[string]string
	omitResolved bool
	calls        []htmlPreviewHostCall
}

func newHTMLPreviewHost(files map[string][]byte) *htmlPreviewHost {
	return &htmlPreviewHost{
		files: files, sizes: make(map[string]int64), resolved: make(map[string]string),
	}
}

func (host *htmlPreviewHost) resolvedPath(path string) string {
	host.mu.Lock()
	defer host.mu.Unlock()
	if resolved, ok := host.resolved[path]; ok {
		return resolved
	}
	return path
}

func (host *htmlPreviewHost) etag(path string) string {
	host.mu.Lock()
	data, ok := host.files[path]
	host.mu.Unlock()
	if !ok {
		return "sha256:" + path
	}
	sum := sha256.Sum256(data)
	return fmt.Sprintf("sha256:%x", sum[:8])
}

func (host *htmlPreviewHost) addCall(call htmlPreviewHostCall) {
	host.mu.Lock()
	defer host.mu.Unlock()
	host.calls = append(host.calls, call)
}

func (host *htmlPreviewHost) snapshotCalls() []htmlPreviewHostCall {
	host.mu.Lock()
	defer host.mu.Unlock()
	return append([]htmlPreviewHostCall(nil), host.calls...)
}

func (host *htmlPreviewHost) size(path string) (int64, bool) {
	host.mu.Lock()
	defer host.mu.Unlock()
	if size, ok := host.sizes[path]; ok {
		return size, true
	}
	data, ok := host.files[path]
	if !ok {
		return 0, false
	}
	return int64(len(data)), true
}

func (host *htmlPreviewHost) data(path string) ([]byte, bool) {
	host.mu.Lock()
	defer host.mu.Unlock()
	data, ok := host.files[path]
	return data, ok
}

func startHTMLPreviewHost(t *testing.T, server *httptest.Server, files map[string][]byte) (string, *htmlPreviewHost) {
	t.Helper()
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	host := newHTMLPreviewHost(files)
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodFileStat:
					var request protocol.FileStatParams
					if err := json.Unmarshal(params, &request); err != nil {
						return nil, err
					}
					host.addCall(htmlPreviewHostCall{method: method, path: request.Path})
					size, ok := host.size(request.Path)
					if !ok {
						return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
					}
					resolvedPath := ""
					if !host.omitResolved {
						resolvedPath = host.resolvedPath(request.Path)
					}
					return protocol.FileStatResult{
						Path: request.Path, Kind: "file", Size: size,
						ETag: host.etag(request.Path), ResolvedPath: resolvedPath,
					}, nil
				case protocol.MethodFileRange:
					var request protocol.FileRangeParams
					if err := json.Unmarshal(params, &request); err != nil {
						return nil, err
					}
					host.addCall(htmlPreviewHostCall{
						method: method, path: request.Path,
						offset: request.Offset, length: request.Length,
					})
					data, ok := host.data(request.Path)
					if !ok {
						return nil, protocol.Errorf(protocol.ErrPathNotFound, "path not found")
					}
					size := int64(len(data))
					if request.Offset >= size {
						return protocol.FileRangeResult{
							Path: request.Path, Offset: request.Offset, Size: size,
							EOF: true, ETag: host.etag(request.Path),
						}, nil
					}
					end := request.Offset + request.Length
					if end > size {
						end = size
					}
					chunk := data[request.Offset:end]
					return protocol.FileRangeResult{
						Path: request.Path, Offset: request.Offset,
						Length: int64(len(chunk)), Size: size,
						EOF: end == size, ETag: host.etag(request.Path),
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
	t.Cleanup(func() { conn.CloseNow() })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	waitMediaHostOnline(t, server, hostID)
	return hostID, host
}

type htmlPreviewGrantResult struct {
	GrantID         string `json:"grantId"`
	URL             string `json:"url"`
	ExpiresAtMillis int64  `json:"expiresAtMillis"`
}

func mintHTMLPreviewGrant(t *testing.T, server *httptest.Server, hostID, worktreeID, path string) (int, []byte, htmlPreviewGrantResult) {
	t.Helper()
	status, body := adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/worktrees/"+worktreeID+"/file/html-preview-grant",
		map[string]string{"path": path})
	var result htmlPreviewGrantResult
	if status == http.StatusOK {
		if err := json.Unmarshal(body, &result); err != nil {
			t.Fatalf("grant response: %s", body)
		}
	}
	return status, body, result
}

func getPreview(t *testing.T, server *httptest.Server, path string, headers map[string]string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, server.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp, body
}

func TestHTMLPreviewGrantAndAssets(t *testing.T) {
	app, server, _ := newTestServer(t)
	files := map[string][]byte{
		"docs/index.html":    []byte("<!doctype html><link rel=stylesheet href=style.css><script type=module src=app.js></script>"),
		"docs/style.css":     []byte("body{color:red}"),
		"docs/app.js":        []byte("console.log('preview')"),
		"docs/data.json":     []byte(`{"ok":true}`),
		"docs/font.woff2":    []byte("wOF2"),
		"docs/video.mp4":     mediaFixture(2048),
		"docs/note.txt":      []byte("not html"),
		"shared/app.js":      []byte("outside"),
		"docs/oversized.bin": nil,
		"index.html":         []byte("<p>root</p>"),
		"root.css":           []byte("body{}"),
	}
	hostID, host := startHTMLPreviewHost(t, server, files)
	host.mu.Lock()
	host.sizes["docs/oversized.bin"] = htmlPreviewMaxBinaryBytes + 1
	host.mu.Unlock()

	status, body, grant := mintHTMLPreviewGrant(t, server, hostID, "wt_1", "docs/index.html")
	if status != http.StatusOK {
		t.Fatalf("mint = %d %s", status, body)
	}
	if len(grant.GrantID) != 32 || grant.URL != "/v1/html-preview/"+grant.GrantID+"/docs/index.html" {
		t.Fatalf("grant = %+v", grant)
	}
	if grant.ExpiresAtMillis <= time.Now().UnixMilli() {
		t.Fatalf("grant expiry = %d", grant.ExpiresAtMillis)
	}

	// Preview URLs are authorized by the grant itself, not the user session.
	resp, data := getPreview(t, server, grant.URL, nil)
	if resp.StatusCode != http.StatusOK || string(data) != string(files["docs/index.html"]) {
		t.Fatalf("index = %d %s", resp.StatusCode, data)
	}
	wantHeaders := map[string]string{
		"Content-Type":                 "text/html; charset=utf-8",
		"Cache-Control":                "private, no-store",
		"X-Content-Type-Options":       "nosniff",
		"Referrer-Policy":              "no-referrer",
		"Access-Control-Allow-Origin":  "*",
		"Cross-Origin-Resource-Policy": "cross-origin",
	}
	for key, want := range wantHeaders {
		if got := resp.Header.Get(key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
	if got := resp.Header.Get("X-Frame-Options"); got != "" {
		t.Errorf("X-Frame-Options = %q, want empty", got)
	}
	csp := resp.Header.Get("Content-Security-Policy")
	for _, want := range []string{
		"default-src 'self'", "connect-src 'self'", "form-action 'self'",
		"object-src 'none'", "base-uri 'self'",
	} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP %q missing %q", csp, want)
		}
	}
	if strings.Contains(csp, "frame-ancestors") {
		t.Errorf("CSP %q must not set frame-ancestors for sandboxed frames", csp)
	}

	// Only document navigations get the Design Mode bridge injected; regular
	// fetches of HTML and other assets stay raw.
	resp, injected := getPreview(t, server, grant.URL, map[string]string{"Sec-Fetch-Dest": "iframe"})
	if resp.StatusCode != http.StatusOK ||
		!strings.Contains(string(injected), `data-icode-preview-bridge="1"`) {
		t.Fatalf("bridge injection = %d", resp.StatusCode)
	}
	if !strings.Contains(string(injected), "icode-preview-bridge") ||
		!strings.Contains(string(injected), "<link rel=stylesheet href=style.css>") ||
		!strings.Contains(string(injected), "<script type=module src=app.js></script>") ||
		!strings.HasPrefix(string(injected), "<!doctype html>") {
		t.Fatalf("injected preview missing bridge or content")
	}
	resp, raw := getPreview(t, server, grant.URL, map[string]string{"Sec-Fetch-Dest": "empty"})
	if resp.StatusCode != http.StatusOK || string(raw) != string(files["docs/index.html"]) {
		t.Fatalf("non-document fetch was rewritten: %d %s", resp.StatusCode, raw)
	}
	resp, css := getPreview(t, server, "/v1/html-preview/"+grant.GrantID+"/docs/style.css",
		map[string]string{"Sec-Fetch-Dest": "iframe"})
	if resp.StatusCode != http.StatusOK || string(css) != string(files["docs/style.css"]) {
		t.Fatalf("css was rewritten: %d %s", resp.StatusCode, css)
	}

	assetBase := "/v1/html-preview/" + grant.GrantID + "/docs/"
	for _, tc := range []struct {
		file string
		mime string
	}{
		{"style.css", "text/css; charset=utf-8"},
		{"app.js", "text/javascript; charset=utf-8"},
		{"data.json", "application/json; charset=utf-8"},
		{"font.woff2", "font/woff2"},
		{"video.mp4", "video/mp4"},
	} {
		resp, data := getPreview(t, server, assetBase+tc.file, nil)
		if resp.StatusCode != http.StatusOK || string(data) != string(files["docs/"+tc.file]) {
			t.Fatalf("%s = %d %d bytes", tc.file, resp.StatusCode, len(data))
		}
		if got := resp.Header.Get("Content-Type"); got != tc.mime {
			t.Errorf("%s content type = %q, want %q", tc.file, got, tc.mime)
		}
	}

	// Hidden files and malformed paths are rejected before the host is called.
	before := len(host.snapshotCalls())
	for _, path := range []string{
		"/v1/html-preview/" + grant.GrantID + "/docs/.env",
		"/v1/html-preview/" + grant.GrantID + "/docs/%2e%2e/shared/app.js",
		"/v1/html-preview/" + grant.GrantID + "/docs/..%2fshared/app.js",
		"/v1/html-preview/not-a-grant/docs/index.html",
	} {
		resp, body := getPreview(t, server, path, nil)
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("GET %s = %d %s, want 404", path, resp.StatusCode, body)
		}
	}
	if len(host.snapshotCalls()) != before {
		t.Fatalf("rejected paths reached host: %+v", host.snapshotCalls()[before:])
	}

	// A valid file outside the document directory is refused until the user
	// allows its folder through the authenticated requests/authorize routes.
	sharedPath := "/v1/html-preview/" + grant.GrantID + "/shared/app.js"
	resp, body = getPreview(t, server, sharedPath, nil)
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(body), htmlPreviewErrDirectoryRequired) {
		t.Fatalf("outside preview = %d %s", resp.StatusCode, body)
	}
	requestsPath := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/html-preview-grant/" + grant.GrantID + "/requests"
	status, body = adminDo(t, server, http.MethodGet, requestsPath, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"directories":["shared"]`) {
		t.Fatalf("requests = %d %s", status, body)
	}
	authorizePath := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/html-preview-grant/" + grant.GrantID + "/directories"
	status, body = adminDo(t, server, http.MethodPost, authorizePath, map[string]string{"path": "shared"})
	if status != http.StatusOK || !strings.Contains(string(body), `"ok":true`) {
		t.Fatalf("authorize = %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodGet, requestsPath, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"directories":[]`) {
		t.Fatalf("requests after authorize = %d %s", status, body)
	}
	resp, data = getPreview(t, server, sharedPath, nil)
	if resp.StatusCode != http.StatusOK || string(data) != "outside" {
		t.Fatalf("allowed preview = %d %s", resp.StatusCode, data)
	}
	status, body = adminDo(t, server, http.MethodPost, authorizePath, map[string]string{"path": "../escape"})
	if status != http.StatusBadRequest {
		t.Fatalf("invalid authorize = %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost,
		"/v1/hosts/"+hostID+"/worktrees/wt_2/file/html-preview-grant/"+grant.GrantID+"/directories",
		map[string]string{"path": "shared"})
	if status != http.StatusNotFound {
		t.Fatalf("foreign authorize = %d %s", status, body)
	}

	resp, body = getPreview(t, server, assetBase+"oversized.bin", nil)
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized = %d %s", resp.StatusCode, body)
	}

	// Range and HEAD are served by the host byte-window reader.
	resp, data = getPreview(t, server, assetBase+"video.mp4", map[string]string{"Range": "bytes=100-199"})
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("range = %d %s", resp.StatusCode, data)
	}
	if got := resp.Header.Get("Content-Range"); got != "bytes 100-199/2048" {
		t.Fatalf("content range = %q", got)
	}
	if want := files["docs/video.mp4"][100:200]; string(data) != string(want) {
		t.Fatalf("range body differs")
	}
	headReq, err := http.NewRequest(http.MethodHead, server.URL+assetBase+"video.mp4", nil)
	if err != nil {
		t.Fatal(err)
	}
	headResp, err := http.DefaultClient.Do(headReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = headResp.Body.Close()
	if headResp.StatusCode != http.StatusOK || headResp.Header.Get("Content-Length") != "2048" {
		t.Fatalf("head = %d %s", headResp.StatusCode, headResp.Header.Get("Content-Length"))
	}

	// Missing files and non-file paths surface host errors.
	_, _, missing := mintHTMLPreviewGrant(t, server, hostID, "wt_1", "docs/missing.html")
	resp, body = getPreview(t, server, missing.URL, nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("missing preview = %d %s", resp.StatusCode, body)
	}

	// Explicit revocation invalidates the URL immediately and only for its
	// owning host/worktree.
	status, body = adminDo(t, server, http.MethodDelete,
		"/v1/hosts/"+hostID+"/worktrees/wt_1/file/html-preview-grant/"+grant.GrantID, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"ok":true`) {
		t.Fatalf("revoke = %d %s", status, body)
	}
	resp, body = getPreview(t, server, grant.URL, nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("revoked preview = %d %s", resp.StatusCode, body)
	}
	status, body = adminDo(t, server, http.MethodDelete,
		"/v1/hosts/"+hostID+"/worktrees/wt_2/file/html-preview-grant/"+grant.GrantID, nil)
	if status != http.StatusNotFound {
		t.Fatalf("foreign revoke = %d %s", status, body)
	}

	// Expiry is enforced by the API clock and prunes the grant.
	_, _, expiring := mintHTMLPreviewGrant(t, server, hostID, "wt_1", "docs/index.html")
	app.htmlPreviews.mu.Lock()
	app.htmlPreviews.grants[expiring.GrantID].expiresAt = app.htmlPreviews.now().Add(-time.Second)
	app.htmlPreviews.mu.Unlock()
	resp, body = getPreview(t, server, expiring.URL, nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expired preview = %d %s", resp.StatusCode, body)
	}

	// A root-level document grants only itself implicitly; sibling assets ask
	// for the worktree root folder first.
	_, _, rootGrant := mintHTMLPreviewGrant(t, server, hostID, "wt_1", "index.html")
	resp, body = getPreview(t, server, rootGrant.URL, nil)
	if resp.StatusCode != http.StatusOK || string(body) != "<p>root</p>" {
		t.Fatalf("root preview = %d %s", resp.StatusCode, body)
	}
	rootCSS := "/v1/html-preview/" + rootGrant.GrantID + "/root.css"
	resp, body = getPreview(t, server, rootCSS, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("root sibling = %d %s", resp.StatusCode, body)
	}
	rootAuthorize := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/html-preview-grant/" + rootGrant.GrantID + "/directories"
	status, body = adminDo(t, server, http.MethodPost, rootAuthorize, map[string]string{"path": ""})
	if status != http.StatusOK {
		t.Fatalf("root authorize = %d %s", status, body)
	}
	resp, body = getPreview(t, server, rootCSS, nil)
	if resp.StatusCode != http.StatusOK || string(body) != "body{}" {
		t.Fatalf("authorized root sibling = %d %s", resp.StatusCode, body)
	}

	// Escaped filenames survive minting and resolution.
	host.mu.Lock()
	host.files["docs/a b.html"] = []byte("<p>space</p>")
	host.mu.Unlock()
	_, _, spaced := mintHTMLPreviewGrant(t, server, hostID, "wt_1", "docs/a b.html")
	if spaced.URL != "/v1/html-preview/"+spaced.GrantID+"/docs/a%20b.html" {
		t.Fatalf("spaced url = %q", spaced.URL)
	}
	resp, body = getPreview(t, server, spaced.URL, nil)
	if resp.StatusCode != http.StatusOK || string(body) != "<p>space</p>" {
		t.Fatalf("spaced preview = %d %s", resp.StatusCode, body)
	}
}

func TestHTMLPreviewGrantValidation(t *testing.T) {
	_, server, _ := newTestServer(t)
	hostID, _ := startHTMLPreviewHost(t, server, map[string][]byte{
		"docs/index.html": []byte("<p>ok</p>"),
	})

	for _, tc := range []struct {
		path string
		code int
	}{
		{"", http.StatusBadRequest},
		{"../index.html", http.StatusBadRequest},
		{"/docs/index.html", http.StatusBadRequest},
		{`docs\index.html`, http.StatusBadRequest},
		{"docs/.github/index.html", http.StatusBadRequest},
		{"docs//index.html", http.StatusBadRequest},
		{"docs/note.txt", http.StatusUnsupportedMediaType},
		{"docs/image.png", http.StatusUnsupportedMediaType},
	} {
		status, body, _ := mintHTMLPreviewGrant(t, server, hostID, "wt_1", tc.path)
		if status != tc.code {
			t.Errorf("mint %q = %d %s, want %d", tc.path, status, body, tc.code)
		}
	}

	// User authentication and CSRF rules apply to minting and revoking.
	req, err := http.NewRequest(http.MethodPost,
		server.URL+"/v1/hosts/"+hostID+"/worktrees/wt_1/file/html-preview-grant",
		strings.NewReader(`{"path":"docs/index.html"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous mint = %d", resp.StatusCode)
	}

	// Offline hosts mint lexically and fail at fetch time with host_offline.
	_, otherServer, _ := newTestServer(t)
	status, body, grant := mintHTMLPreviewGrant(t, otherServer, "hst_offline", "wt_1", "docs/index.html")
	if status != http.StatusOK {
		t.Fatalf("offline mint = %d %s", status, body)
	}
	resp, data := getPreview(t, otherServer, grant.URL, nil)
	if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(data), protocol.ErrHostOffline) {
		t.Fatalf("offline preview = %d %s", resp.StatusCode, data)
	}
}

func TestHTMLPreviewGrantStoreLimits(t *testing.T) {
	now := time.Unix(1700000000, 0)
	store := newHTMLPreviewGrantStore(func() time.Time { return now })
	for index := 0; index < htmlPreviewMaxGrants+2; index++ {
		grant := store.mint("hst", "wt", "docs", fmt.Sprintf("docs/%d.html", index))
		if grant.id == "" {
			t.Fatal("mint returned empty id")
		}
	}
	store.mu.Lock()
	count := len(store.grants)
	store.mu.Unlock()
	if count != htmlPreviewMaxGrants {
		t.Fatalf("grant count = %d, want %d", count, htmlPreviewMaxGrants)
	}

	active := store.mint("hst", "wt", "docs", "docs/index.html")
	now = now.Add(htmlPreviewGrantTTL + time.Second)
	if _, ok := store.lookup(active.id); ok {
		t.Fatal("expired grant still active")
	}
	store.mu.Lock()
	count = len(store.grants)
	store.mu.Unlock()
	if count != 0 {
		t.Fatalf("expired grants remain: %d", count)
	}
}

func TestHTMLPreviewSymlinkAndHostResolvedPath(t *testing.T) {
	_, server, _ := newTestServer(t)
	linkData := []byte("body{color:blue}")
	files := map[string][]byte{
		"docs/index.html":     []byte("<link rel=stylesheet href=link.css><link rel=stylesheet href=leak.css>"),
		"docs/link.css":       linkData,
		"shared/theme.css":    linkData,
		"docs/leak.css":       []byte("secret"),
		"internal-secret.css": []byte("secret"),
	}
	hostID, host := startHTMLPreviewHost(t, server, files)
	host.mu.Lock()
	host.resolved["docs/link.css"] = "shared/theme.css"
	host.resolved["docs/leak.css"] = ".env"
	host.mu.Unlock()

	_, _, grant := mintHTMLPreviewGrant(t, server, hostID, "wt_1", "docs/index.html")
	requestsPath := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/html-preview-grant/" + grant.GrantID + "/requests"
	authorizePath := "/v1/hosts/" + hostID + "/worktrees/wt_1/file/html-preview-grant/" + grant.GrantID + "/directories"
	linkURL := "/v1/html-preview/" + grant.GrantID + "/docs/link.css"

	resp, body := getPreview(t, server, linkURL, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("symlink preview = %d %s", resp.StatusCode, body)
	}
	status, body := adminDo(t, server, http.MethodGet, requestsPath, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"directories":["shared"]`) {
		t.Fatalf("symlink requests = %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, authorizePath, map[string]string{"path": "shared"})
	if status != http.StatusOK {
		t.Fatalf("symlink authorize = %d %s", status, body)
	}
	resp, body = getPreview(t, server, linkURL, nil)
	if resp.StatusCode != http.StatusOK || string(body) != string(linkData) {
		t.Fatalf("authorized symlink = %d %s", resp.StatusCode, body)
	}
	calls := host.snapshotCalls()
	last := calls[len(calls)-1]
	if last.method != protocol.MethodFileRange || last.path != "shared/theme.css" {
		t.Fatalf("range read did not use resolved path: %+v", last)
	}

	// A symlink aimed at a hidden/resolved path outside policy stays hidden even
	// when its requested path looks safe.
	resp, body = getPreview(t, server, "/v1/html-preview/"+grant.GrantID+"/docs/leak.css", nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("hidden target preview = %d %s", resp.StatusCode, body)
	}
	status, body = adminDo(t, server, http.MethodGet, requestsPath, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"directories":[]`) {
		t.Fatalf("hidden target recorded a request: %d %s", status, body)
	}

	// Older hosts without canonical path support fail closed.
	host.mu.Lock()
	host.omitResolved = true
	host.mu.Unlock()
	resp, body = getPreview(t, server, grant.URL, nil)
	if resp.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), protocol.ErrHostUnsupported) {
		t.Fatalf("older host preview = %d %s", resp.StatusCode, body)
	}
}

func TestHTMLPreviewPathAndTypes(t *testing.T) {
	for _, value := range []string{
		"index.html", "docs/index.html", "docs/My Page.HTML", "a_b/c-1/file.htm",
	} {
		normalized, err := normalizeHTMLPreviewPath(value)
		if err != nil || normalized != value {
			t.Errorf("normalizeHTMLPreviewPath(%q) = %q, %v", value, normalized, err)
		}
	}
	for _, value := range []string{
		"", "/abs.html", "../escape.html", "a/../b.html", "a/./b.html",
		"a//b.html", `a\b.html`, "a/.hidden/b.html", "a\x00b.html", "C:/a.html",
	} {
		if _, err := normalizeHTMLPreviewPath(value); err == nil {
			t.Errorf("normalizeHTMLPreviewPath(%q) succeeded", value)
		}
	}

	grant := htmlPreviewGrant{root: "docs"}
	if !htmlPreviewGrantAllows(grant, "docs/index.html") ||
		!htmlPreviewGrantAllows(grant, "docs/assets/app.js") ||
		htmlPreviewGrantAllows(grant, "shared/app.js") ||
		htmlPreviewGrantAllows(grant, "docs") ||
		htmlPreviewGrantAllows(grant, "docs2/index.html") {
		t.Fatal("grant path scope is wrong")
	}
	rootGrant := htmlPreviewGrant{entryPath: "index.html"}
	if !htmlPreviewGrantAllows(rootGrant, "index.html") ||
		htmlPreviewGrantAllows(rootGrant, "assets/app.js") {
		t.Fatal("root grant should allow only its entry implicitly")
	}
	rootGrant.authorizedRoots = []string{""}
	if !htmlPreviewGrantAllows(rootGrant, "assets/app.js") {
		t.Fatal("authorized worktree root should allow files")
	}
	expanded := htmlPreviewGrant{root: "docs", authorizedRoots: []string{"shared", ""}}
	if !htmlPreviewGrantAllows(expanded, "shared/app.js") ||
		!htmlPreviewGrantAllows(expanded, "anywhere/file.css") ||
		!htmlPreviewDirectoryCovers("shared", "shared/assets") ||
		!htmlPreviewDirectoryCovers("", "anything") ||
		htmlPreviewDirectoryCovers("docs", "docs2") {
		t.Fatal("authorized directory scope is wrong")
	}

	for _, tc := range []struct {
		path string
		mime string
	}{
		{"index.html", "text/html; charset=utf-8"},
		{"page.HTM", "text/html; charset=utf-8"},
		{"app.mjs", "text/javascript; charset=utf-8"},
		{"data.json", "application/json; charset=utf-8"},
		{"icon.svg", "image/svg+xml"},
		{"photo.png", "image/png"},
		{"movie.mov", "video/quicktime"},
		{"sound.mp3", "audio/mpeg"},
		{"font.woff2", "font/woff2"},
		{"app.wasm", "application/wasm"},
		{"archive.bin", "application/octet-stream"},
		{"no-extension", "application/octet-stream"},
	} {
		if got := htmlPreviewContentType(tc.path); got != tc.mime {
			t.Errorf("content type %q = %q, want %q", tc.path, got, tc.mime)
		}
	}
	if htmlPreviewSizeLimit("text/html; charset=utf-8") != htmlPreviewMaxTextBytes ||
		htmlPreviewSizeLimit("application/json; charset=utf-8") != htmlPreviewMaxTextBytes ||
		htmlPreviewSizeLimit("image/png") != htmlPreviewMaxBinaryBytes ||
		htmlPreviewSizeLimit("application/octet-stream") != htmlPreviewMaxBinaryBytes {
		t.Fatal("size limits are wrong")
	}
}
