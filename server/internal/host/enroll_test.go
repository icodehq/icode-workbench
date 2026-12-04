package host

import "testing"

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
