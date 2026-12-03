package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const probeTimeout = 10 * time.Second

// ProbeCode is the stable outcome of a provider connectivity test.
type ProbeCode string

const (
	ProbeOK               ProbeCode = "ok"
	ProbeAuthFailed       ProbeCode = "auth_failed"
	ProbeModelOrEndpoint  ProbeCode = "model_or_endpoint"
	ProbeProxyAuth        ProbeCode = "proxy_auth_required"
	ProbeTimeout          ProbeCode = "timeout"
	ProbeProxyUnreachable ProbeCode = "proxy_unreachable"
	ProbeUnreachable      ProbeCode = "unreachable"
	ProbeInternal         ProbeCode = "internal"
)

// ProbeResult is a sanitized connectivity result. Status is 0 when no HTTP
// response was received. Message never contains the key.
type ProbeResult struct {
	OK      bool
	Code    ProbeCode
	Status  int
	Latency time.Duration
	Message string
}

// MarshalJSON exposes latency as milliseconds for the Settings API.
func (r ProbeResult) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		OK        bool      `json:"ok"`
		Code      ProbeCode `json:"code"`
		Status    int       `json:"status"`
		LatencyMS int64     `json:"latencyMs"`
		Message   string    `json:"message"`
	}{
		OK:        r.OK,
		Code:      r.Code,
		Status:    r.Status,
		LatencyMS: r.Latency.Milliseconds(),
		Message:   r.Message,
	})
}

var proxyFailurePattern = regexp.MustCompile(
	`(?i)(CONNECT tunnel failed|could not resolve proxy|proxy CONNECT aborted|ERR_PROXY_|ERR_TUNNEL_|ERR_SOCKS_|Received HTTP code 407|HTTP/\d(\.\d)? 407|status(?: code)? 407|proxyconnect|socks connect|proxy authentication required)`,
)

type probeMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type anthropicProbeBody struct {
	Model     string         `json:"model"`
	MaxTokens int            `json:"max_tokens"`
	Messages  []probeMessage `json:"messages"`
}

type responsesProbeBody struct {
	Model           string `json:"model"`
	Input           string `json:"input"`
	MaxOutputTokens int    `json:"max_output_tokens"`
}

type chatProbeBody struct {
	Model     string         `json:"model"`
	MaxTokens int            `json:"max_tokens"`
	Messages  []probeMessage `json:"messages"`
}

type probeRequest struct {
	url     string
	headers map[string]string
	body    []byte
}

type probeOptions struct {
	timeout time.Duration
	client  *http.Client
}

func defaultProbeOptions() probeOptions {
	return probeOptions{
		timeout: probeTimeout,
		client: &http.Client{
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

// Probe sends one minimal, user-triggered request to the configured endpoint.
// Expected network/auth/model outcomes are ProbeResult values; the error is
// non-nil only for invalid config, nil context, or caller cancellation.
func Probe(ctx context.Context, cfg Config) (ProbeResult, error) {
	return probeWithOptions(ctx, cfg, defaultProbeOptions())
}

func probeWithOptions(ctx context.Context, cfg Config, opts probeOptions) (ProbeResult, error) {
	if ctx == nil {
		return ProbeResult{}, ErrNilContext
	}
	if err := cfg.Validate(); err != nil {
		return ProbeResult{}, err
	}
	protocol, ok := ProtocolFor(cfg.Harness)
	if !ok {
		return ProbeResult{}, configError("Harness", "unsupported harness")
	}
	request, err := buildProbeRequest(protocol, cfg)
	if err != nil {
		return ProbeResult{}, err
	}
	if opts.timeout <= 0 {
		opts.timeout = probeTimeout
	}
	if opts.client == nil {
		opts.client = defaultProbeOptions().client
	}

	probeCtx, cancel := context.WithTimeout(ctx, opts.timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodPost, request.url, bytes.NewReader(request.body))
	if err != nil {
		return ProbeResult{}, err
	}
	for key, value := range request.headers {
		req.Header.Set(key, value)
	}

	started := time.Now()
	resp, err := opts.client.Do(req)
	latency := time.Since(started)
	if err != nil {
		if ctx.Err() != nil {
			return ProbeResult{}, ctx.Err()
		}
		message := sanitizeMessage(err.Error(), cfg.APIKey.reveal())
		if probeCtx.Err() == context.DeadlineExceeded {
			return probeResult(ProbeTimeout, 0, latency, fmt.Sprintf("The provider did not answer within %s.", opts.timeout)), nil
		}
		if proxyFailurePattern.MatchString(err.Error()) {
			return probeResult(ProbeProxyUnreachable, 0, latency, "Could not reach the provider through the proxy: "+message), nil
		}
		return probeResult(ProbeUnreachable, 0, latency, "Could not reach the provider: "+message), nil
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return probeResult(ProbeOK, resp.StatusCode, latency, fmt.Sprintf("Reached the provider (HTTP %d).", resp.StatusCode)), nil
	}

	body := ""
	if len(cfg.APIKey.reveal()) <= safeKeyBodyLimit {
		body, _ = readCapped(resp.Body, probeBodyCap)
		body = sanitizeMessage(body, cfg.APIKey.reveal())
	}

	switch resp.StatusCode {
	case http.StatusProxyAuthRequired:
		return probeResult(ProbeProxyAuth, resp.StatusCode, latency,
			"The proxy requires authentication (HTTP 407). Proxy credentials are not supported; configure an unauthenticated proxy."), nil
	case http.StatusUnauthorized, http.StatusForbidden:
		return probeResult(ProbeAuthFailed, resp.StatusCode, latency,
			appendBody(fmt.Sprintf("The provider rejected the API key (HTTP %d).", resp.StatusCode), body)), nil
	case http.StatusNotFound:
		return probeResult(ProbeModelOrEndpoint, resp.StatusCode, latency,
			appendBody("The endpoint was not found (HTTP 404). Check the base URL.", body)), nil
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return probeResult(ProbeModelOrEndpoint, resp.StatusCode, latency,
			appendBody(fmt.Sprintf("The provider rejected the request (HTTP %d). Check the model and endpoint.", resp.StatusCode), body)), nil
	default:
		return probeResult(ProbeInternal, resp.StatusCode, latency,
			appendBody(fmt.Sprintf("The provider answered HTTP %d.", resp.StatusCode), body)), nil
	}
}

func buildProbeRequest(protocol Protocol, cfg Config) (probeRequest, error) {
	headers := map[string]string{"content-type": "application/json"}
	key := cfg.APIKey.reveal()

	switch protocol {
	case ProtocolAnthropic:
		headers["anthropic-version"] = anthropicVersion
		if cfg.effectiveAuthStyle() == apiKeyStyle {
			headers["x-api-key"] = key
		} else {
			headers["authorization"] = "Bearer " + key
		}
		body, err := marshalJSON(anthropicProbeBody{
			Model:     cfg.Model,
			MaxTokens: 1,
			Messages:  []probeMessage{{Role: "user", Content: "ping"}},
		}, false)
		if err != nil {
			return probeRequest{}, err
		}
		return probeRequest{url: claudeProbeURL(cfg.BaseURL), headers: headers, body: body}, nil

	case ProtocolOpenAIResponses:
		headers["authorization"] = "Bearer " + key
		body, err := marshalJSON(responsesProbeBody{
			Model:           cfg.Model,
			Input:           "ping",
			MaxOutputTokens: 1,
		}, false)
		if err != nil {
			return probeRequest{}, err
		}
		return probeRequest{url: openAIProbeURL(cfg.BaseURL, "/responses"), headers: headers, body: body}, nil

	case ProtocolOpenAIChat:
		headers["authorization"] = "Bearer " + key
		body, err := marshalJSON(chatProbeBody{
			Model:     cfg.Model,
			MaxTokens: 1,
			Messages:  []probeMessage{{Role: "user", Content: "ping"}},
		}, false)
		if err != nil {
			return probeRequest{}, err
		}
		return probeRequest{url: openAIProbeURL(cfg.BaseURL, "/chat/completions"), headers: headers, body: body}, nil

	default:
		return probeRequest{}, fmt.Errorf("provider: unsupported protocol %q", protocol)
	}
}

func claudeProbeURL(baseURL string) string {
	base := trimBaseURL(baseURL)
	if strings.HasSuffix(base, "/v1") {
		return base + "/messages"
	}
	return base + "/v1/messages"
}

func openAIProbeURL(baseURL, path string) string {
	base := trimBaseURL(baseURL)
	if strings.HasSuffix(base, "/v1") {
		return base + path
	}
	return base + "/v1" + path
}

func appendBody(message, body string) string {
	if body == "" {
		return message
	}
	return message + " " + body
}

func probeResult(code ProbeCode, status int, latency time.Duration, message string) ProbeResult {
	return ProbeResult{
		OK:      code == ProbeOK,
		Code:    code,
		Status:  status,
		Latency: latency,
		Message: truncateRunes(message, probeMessageMax),
	}
}
