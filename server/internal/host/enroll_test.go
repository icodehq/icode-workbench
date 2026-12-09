package host

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestEnrollPlatformOverride(t *testing.T) {
	var body map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"hostId":"hst_test","hostToken":"host_test"}`))
	}))
	defer server.Close()

	identity, err := Enroll(context.Background(), EnrollOptions{
		APIURL: server.URL, Token: "ent_test", Name: "Ubuntu (WSL)",
		DataDir: t.TempDir(), Version: "test", Platform: "linux", Arch: "arm64",
		Insecure: true,
	})
	if err != nil {
		t.Fatalf("Enroll: %v", err)
	}
	if identity.HostID != "hst_test" {
		t.Fatalf("host ID = %q", identity.HostID)
	}
	if body["platform"] != "linux" || body["arch"] != "arm64" {
		t.Fatalf("enrollment body = %#v", body)
	}
	if body["name"] != "Ubuntu (WSL)" || body["version"] != "test" {
		t.Fatalf("enrollment body = %#v", body)
	}
}

func TestAPIURLKeepsContextPath(t *testing.T) {
	got, err := normalizeAPIURL("https://example.com/icode/", false)
	if err != nil {
		t.Fatalf("normalizeAPIURL: %v", err)
	}
	if got != "https://example.com/icode" {
		t.Fatalf("URL = %q", got)
	}
	ws, err := websocketURL(got)
	if err != nil {
		t.Fatalf("websocketURL: %v", err)
	}
	if ws != "wss://example.com/icode/v1/host/connect" {
		t.Fatalf("WS URL = %q", ws)
	}
	if _, err := normalizeAPIURL("https://example.com/a/../b", false); err == nil {
		t.Fatal("path traversal URL accepted")
	}
}
