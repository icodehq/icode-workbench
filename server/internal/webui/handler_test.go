package webui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestPlaceholderHandler(t *testing.T) {
	handler := NewHandler(nil, false, []byte("<h1>placeholder</h1>"))
	server := httptest.NewServer(handler)
	defer server.Close()

	resp, err := http.Get(server.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	body := readBody(t, resp)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, "placeholder") {
		t.Fatalf("/ = %d %s", resp.StatusCode, body)
	}
	if resp.Header.Get("X-Frame-Options") != "DENY" {
		t.Fatalf("security headers = %v", resp.Header)
	}
	csp := resp.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "img-src 'self' data: https:") || strings.Contains(csp, "http:") {
		t.Fatalf("image CSP = %q", csp)
	}
	resp, err = http.Get(server.URL + "/login")
	if err != nil {
		t.Fatal(err)
	}
	if body := readBody(t, resp); resp.StatusCode != http.StatusOK || !strings.Contains(body, "placeholder") {
		t.Fatalf("/login = %d %s", resp.StatusCode, body)
	}
	resp, err = http.Get(server.URL + "/assets/app.js")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("missing asset = %d", resp.StatusCode)
	}
	resp, err = http.Get(server.URL + "/v1/foo")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("api path = %d", resp.StatusCode)
	}
}

func TestBundleHandler(t *testing.T) {
	assets := fstest.MapFS{
		"index.html":           {Data: []byte("<html>app</html>")},
		"assets/app.js":        {Data: []byte("console.log('app')")},
		"manifest.webmanifest": {Data: []byte(`{"name":"iCode"}`)},
		"icons/icon-192.png":   {Data: []byte("png")},
	}
	handler := NewHandler(assets, true, nil)
	server := httptest.NewServer(handler)
	defer server.Close()

	resp, err := http.Get(server.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	if body := readBody(t, resp); resp.StatusCode != http.StatusOK || !strings.Contains(body, "app") {
		t.Fatalf("/ = %d %s", resp.StatusCode, body)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("index cache = %q", got)
	}
	resp, err = http.Get(server.URL + "/settings/users")
	if err != nil {
		t.Fatal(err)
	}
	if body := readBody(t, resp); resp.StatusCode != http.StatusOK || !strings.Contains(body, "app") {
		t.Fatalf("deep link = %d %s", resp.StatusCode, body)
	}
	resp, err = http.Get(server.URL + "/assets/app.js")
	if err != nil {
		t.Fatal(err)
	}
	_ = readBody(t, resp)
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("asset = %d %v", resp.StatusCode, resp.Header)
	}
	resp, err = http.Get(server.URL + "/assets/missing.js")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("missing asset = %d", resp.StatusCode)
	}

	resp, err = http.Get(server.URL + "/manifest.webmanifest")
	if err != nil {
		t.Fatal(err)
	}
	if body := readBody(t, resp); resp.StatusCode != http.StatusOK || body != `{"name":"iCode"}` {
		t.Fatalf("manifest = %d %s", resp.StatusCode, body)
	}
	if got := resp.Header.Get("Content-Type"); got != "application/manifest+json" {
		t.Fatalf("manifest content type = %q", got)
	}

	resp, err = http.Get(server.URL + "/icons/icon-192.png")
	if err != nil {
		t.Fatal(err)
	}
	_ = readBody(t, resp)
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "image/png" {
		t.Fatalf("icon = %d %v", resp.StatusCode, resp.Header)
	}
}

func readBody(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer resp.Body.Close()
	data := make([]byte, 0, 1024)
	buf := make([]byte, 1024)
	for {
		n, err := resp.Body.Read(buf)
		data = append(data, buf[:n]...)
		if err != nil {
			break
		}
	}
	return string(data)
}
