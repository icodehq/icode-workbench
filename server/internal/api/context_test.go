package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNormalizeContextPath(t *testing.T) {
	valid := map[string]string{
		"":        "",
		"/":       "",
		"icode":   "/icode",
		"/icode":  "/icode",
		"/icode/": "/icode",
		"/a/b":    "/a/b",
	}
	for input, want := range valid {
		got, err := NormalizeContextPath(input)
		if err != nil || got != want {
			t.Fatalf("NormalizeContextPath(%q) = %q, %v; want %q", input, got, err, want)
		}
	}
	for _, input := range []string{"/v1", "/v1/x", "/a/../b", "//a", "/a?b", "/a#b", "/a\\b"} {
		if _, err := NormalizeContextPath(input); err == nil {
			t.Fatalf("NormalizeContextPath(%q) succeeded", input)
		}
	}
}

func TestContextPathHandler(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("web"))
	})
	server := &Server{mux: mux, contextPath: "/icode"}
	handler := server.Handler()

	request := httptest.NewRequest(http.MethodGet, "/icode/v1/health", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Body.String() != `{"ok":true}` {
		t.Fatalf("health = %d %q", response.Code, response.Body.String())
	}

	request = httptest.NewRequest(http.MethodGet, "/", nil)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusFound || response.Header().Get("Location") != "/icode/" {
		t.Fatalf("root redirect = %d %q", response.Code, response.Header().Get("Location"))
	}

	request = httptest.NewRequest(http.MethodGet, "/icode/", nil)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Body.String() != "web" {
		t.Fatalf("web = %d %q", response.Code, response.Body.String())
	}
}
