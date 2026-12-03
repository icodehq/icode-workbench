package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func probeConfigFor(h Harness, serverURL string) Config {
	cfg := validConfig(h)
	cfg.BaseURL = serverURL
	cfg.Model = "test-model"
	cfg.APIKey = NewSecret("sk-probe-123456")
	return cfg
}

func TestProbeRequests(t *testing.T) {
	type request struct {
		path    string
		headers http.Header
		body    map[string]any
	}
	requests := make(chan request, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		requests <- request{path: r.URL.Path, headers: r.Header.Clone(), body: body}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	t.Run("claude auth token", func(t *testing.T) {
		cfg := probeConfigFor(Claude, server.URL)
		result, err := Probe(context.Background(), cfg)
		if err != nil {
			t.Fatal(err)
		}
		if !result.OK || result.Status != http.StatusOK {
			t.Fatalf("result = %+v", result)
		}
		req := <-requests
		if req.path != "/v1/messages" {
			t.Errorf("path = %q", req.path)
		}
		if got := req.headers.Get("anthropic-version"); got != anthropicVersion {
			t.Errorf("anthropic-version = %q", got)
		}
		if got := req.headers.Get("authorization"); got != "Bearer "+cfg.APIKey.reveal() {
			t.Errorf("authorization = %q", got)
		}
		if req.body["model"] != "test-model" || req.body["max_tokens"] != float64(1) {
			t.Errorf("body = %#v", req.body)
		}
	})

	t.Run("claude api key", func(t *testing.T) {
		cfg := probeConfigFor(Claude, server.URL)
		cfg.AuthStyle = apiKeyStyle
		if _, err := Probe(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		req := <-requests
		if got := req.headers.Get("x-api-key"); got != cfg.APIKey.reveal() {
			t.Errorf("x-api-key = %q", got)
		}
		if got := req.headers.Get("authorization"); got != "" {
			t.Errorf("authorization = %q, want empty", got)
		}
	})

	t.Run("codex", func(t *testing.T) {
		cfg := probeConfigFor(Codex, server.URL)
		if _, err := Probe(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		req := <-requests
		if req.path != "/v1/responses" {
			t.Errorf("path = %q", req.path)
		}
		if req.body["input"] != "ping" || req.body["max_output_tokens"] != float64(1) {
			t.Errorf("body = %#v", req.body)
		}
	})

	for _, harness := range []Harness{OpenCode, Pi} {
		t.Run(string(harness), func(t *testing.T) {
			cfg := probeConfigFor(harness, server.URL)
			if _, err := Probe(context.Background(), cfg); err != nil {
				t.Fatal(err)
			}
			req := <-requests
			if req.path != "/v1/chat/completions" {
				t.Errorf("path = %q", req.path)
			}
			messages, ok := req.body["messages"].([]any)
			if !ok || len(messages) != 1 {
				t.Errorf("messages = %#v", req.body["messages"])
			}
		})
	}

	t.Run("explicit v1 base", func(t *testing.T) {
		cfg := probeConfigFor(OpenCode, server.URL+"/v1")
		if _, err := Probe(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		req := <-requests
		if req.path != "/v1/chat/completions" {
			t.Errorf("path = %q", req.path)
		}
	})
}

func TestProbeStatusMapping(t *testing.T) {
	tests := []struct {
		status int
		code   ProbeCode
	}{
		{http.StatusOK, ProbeOK},
		{http.StatusNoContent, ProbeOK},
		{http.StatusProxyAuthRequired, ProbeProxyAuth},
		{http.StatusUnauthorized, ProbeAuthFailed},
		{http.StatusForbidden, ProbeAuthFailed},
		{http.StatusNotFound, ProbeModelOrEndpoint},
		{http.StatusBadRequest, ProbeModelOrEndpoint},
		{http.StatusUnprocessableEntity, ProbeModelOrEndpoint},
		{http.StatusInternalServerError, ProbeInternal},
		{http.StatusFound, ProbeInternal},
	}
	for _, tc := range tests {
		t.Run(fmt.Sprintf("%d", tc.status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, "provider body")
			}))
			defer server.Close()
			cfg := probeConfigFor(Codex, server.URL)
			result, err := Probe(context.Background(), cfg)
			if err != nil {
				t.Fatal(err)
			}
			if result.Code != tc.code || result.Status != tc.status {
				t.Fatalf("result = %+v, want code %q status %d", result, tc.code, tc.status)
			}
			if result.OK != (tc.code == ProbeOK) {
				t.Errorf("OK = %v for code %q", result.OK, tc.code)
			}
		})
	}
}

func TestProbeDoesNotFollowRedirect(t *testing.T) {
	var hits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()
	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer redirector.Close()

	cfg := probeConfigFor(Codex, redirector.URL)
	result, err := Probe(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	if result.Code != ProbeInternal || result.Status != http.StatusFound {
		t.Fatalf("result = %+v, want internal/302", result)
	}
	if hits.Load() != 0 {
		t.Errorf("redirect target received %d requests", hits.Load())
	}
}

func TestProbeTimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(100 * time.Millisecond)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	cfg := probeConfigFor(Codex, server.URL)
	opts := defaultProbeOptions()
	opts.timeout = 20 * time.Millisecond
	result, err := probeWithOptions(context.Background(), cfg, opts)
	if err != nil {
		t.Fatalf("probeWithOptions error: %v", err)
	}
	if result.Code != ProbeTimeout || result.Status != 0 {
		t.Fatalf("result = %+v, want timeout", result)
	}
}

func TestProbeCallerCancellation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(100 * time.Millisecond)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	cfg := probeConfigFor(Codex, server.URL)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := Probe(ctx, cfg)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Probe error = %v, want context.Canceled", err)
	}
}

func TestProbeBodySanitization(t *testing.T) {
	const key = "sk-probe-sanitize-123456"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, key+" "+strings.Repeat("x", 5000))
	}))
	defer server.Close()

	cfg := probeConfigFor(Claude, server.URL)
	cfg.APIKey = NewSecret(key)
	result, err := Probe(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(result.Message, key) {
		t.Errorf("message leaked key: %q", result.Message)
	}
	if len([]rune(result.Message)) > probeMessageMax {
		t.Errorf("message length = %d", len([]rune(result.Message)))
	}
}

func TestProbeLongKeyOmitsBody(t *testing.T) {
	key := strings.Repeat("K", 2000)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, "echo "+key)
	}))
	defer server.Close()

	cfg := probeConfigFor(Claude, server.URL)
	cfg.APIKey = NewSecret(key)
	result, err := Probe(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(result.Message, key) || strings.Contains(result.Message, "echo") {
		t.Errorf("long-key body was included: %q", result.Message)
	}
}

func TestProbeInputValidation(t *testing.T) {
	cfg := validConfig(Codex)
	cfg.APIKey = Secret{}
	if _, err := Probe(context.Background(), cfg); !errors.Is(err, ErrInvalidConfig) {
		t.Errorf("Probe invalid config error = %v", err)
	}
	if _, err := Probe(nil, validConfig(Codex)); !errors.Is(err, ErrNilContext) {
		t.Errorf("Probe nil context error = %v", err)
	}

	var nilCtx context.Context
	if _, err := Probe(nilCtx, validConfig(Codex)); !errors.Is(err, ErrNilContext) {
		t.Errorf("Probe typed nil context error = %v", err)
	}
}

func TestProbeResultJSON(t *testing.T) {
	result := ProbeResult{OK: true, Code: ProbeOK, Status: 200, Latency: 1500 * time.Millisecond, Message: "ok"}
	data, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	var value map[string]any
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	if value["latencyMs"] != float64(1500) || value["status"] != float64(200) || value["code"] != string(ProbeOK) {
		t.Errorf("JSON = %s", data)
	}
}

func TestSanitizeMessage(t *testing.T) {
	got := sanitizeMessage("sk-abcdef Bearer tok https://user:pass@example.com/\x00  x", "tok")
	for _, forbidden := range []string{"sk-abcdef", "Bearer tok", "user:pass"} {
		if strings.Contains(got, forbidden) {
			t.Errorf("sanitized message still has %q: %q", forbidden, got)
		}
	}
	if strings.Contains(got, "\x00") {
		t.Errorf("control char remains: %q", got)
	}
	if got := sanitizeMessage(strings.Repeat("a", 500), ""); len([]rune(got)) != probeMessageCap {
		t.Errorf("truncation length = %d, want %d", len([]rune(got)), probeMessageCap)
	}
}

func TestProxyFailurePattern(t *testing.T) {
	for _, value := range []string{"proxyconnect tcp: dial tcp", "socks connect failed", "Received HTTP code 407"} {
		if !proxyFailurePattern.MatchString(value) {
			t.Errorf("proxy pattern missed %q", value)
		}
	}
	if proxyFailurePattern.MatchString("dns lookup failed") {
		t.Error("proxy pattern matched a DNS error")
	}
}

func TestReadCapped(t *testing.T) {
	got, err := readCapped(strings.NewReader(strings.Repeat("a", 3000)), 2048)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2048 {
		t.Errorf("readCapped length = %d, want 2048", len(got))
	}
}
