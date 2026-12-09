package host

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"runtime"
	"strings"
	"time"
)

// EnrollOptions configures one host enrollment.
type EnrollOptions struct {
	APIURL   string
	Token    string
	Name     string
	DataDir  string
	CAFile   string
	Version  string
	Platform string
	Arch     string
	Insecure bool
	Client   *http.Client
}

// Enroll redeems an enrollment token and writes host.json.
func Enroll(ctx context.Context, opts EnrollOptions) (Identity, error) {
	baseURL, err := normalizeAPIURL(opts.APIURL, opts.Insecure)
	if err != nil {
		return Identity{}, err
	}
	if strings.TrimSpace(opts.Token) == "" {
		return Identity{}, fmt.Errorf("host: enrollment token is required")
	}
	if strings.TrimSpace(opts.Name) == "" {
		return Identity{}, fmt.Errorf("host: host name is required")
	}
	client := opts.Client
	if client == nil {
		client, err = newHTTPClient(opts.CAFile)
		if err != nil {
			return Identity{}, err
		}
	}
	platform := strings.TrimSpace(opts.Platform)
	if platform == "" {
		platform = runtime.GOOS
	}
	arch := strings.TrimSpace(opts.Arch)
	if arch == "" {
		arch = runtime.GOARCH
	}
	body, err := json.Marshal(map[string]string{
		"enrollmentToken": opts.Token,
		"name":            opts.Name,
		"platform":        platform,
		"arch":            arch,
		"version":         opts.Version,
	})
	if err != nil {
		return Identity{}, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, baseURL+"/v1/hosts/enroll", bytes.NewReader(body))
	if err != nil {
		return Identity{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return Identity{}, fmt.Errorf("host: enroll request failed: %w", err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return Identity{}, err
	}
	if resp.StatusCode != http.StatusOK {
		return Identity{}, fmt.Errorf("host: enrollment rejected (HTTP %d)", resp.StatusCode)
	}
	var result struct {
		HostID    string `json:"hostId"`
		HostToken string `json:"hostToken"`
	}
	if err := json.Unmarshal(data, &result); err != nil || result.HostID == "" || result.HostToken == "" {
		return Identity{}, fmt.Errorf("host: invalid enrollment response")
	}
	identity := Identity{
		Version:    identityVersion,
		APIURL:     baseURL,
		HostID:     result.HostID,
		HostToken:  result.HostToken,
		Name:       strings.TrimSpace(opts.Name),
		CAFile:     opts.CAFile,
		EnrolledAt: time.Now().UTC(),
	}
	if err := SaveIdentity(opts.DataDir, identity); err != nil {
		return Identity{}, err
	}
	return identity, nil
}

func normalizeAPIURL(value string, insecure bool) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err != nil || parsed.Host == "" {
		return "", fmt.Errorf("host: invalid API URL")
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("host: API URL must not contain credentials, query, or fragment")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		if strings.ContainsAny(parsed.Path, "?#\\\x00\r\n") || strings.Contains(parsed.Path, "..") {
			return "", fmt.Errorf("host: API URL path is invalid")
		}
		cleaned := path.Clean(parsed.Path)
		if cleaned != strings.TrimRight(parsed.Path, "/") {
			return "", fmt.Errorf("host: API URL path is invalid")
		}
		parsed.Path = cleaned
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
	case "http":
		if !insecure {
			return "", fmt.Errorf("host: plaintext API URL requires --insecure-dev")
		}
		if !isLoopbackHost(parsed.Hostname()) {
			return "", fmt.Errorf("host: plaintext API URL must be loopback")
		}
	default:
		return "", fmt.Errorf("host: API URL scheme must be https or http")
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Path == "/" {
		parsed.Path = ""
	}
	parsed.RawPath = ""
	return strings.TrimRight(parsed.String(), "/"), nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func newHTTPClient(caFile string) (*http.Client, error) {
	config := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		data, err := os.ReadFile(caFile)
		if err != nil {
			return nil, fmt.Errorf("host: read CA file: %w", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(data) {
			return nil, fmt.Errorf("host: CA file contains no certificates")
		}
		config.RootCAs = pool
	}
	return &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: config,
		},
	}, nil
}

func websocketURL(apiURL string) (string, error) {
	parsed, err := url.Parse(apiURL)
	if err != nil || parsed.Host == "" {
		return "", fmt.Errorf("host: invalid API URL")
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		parsed.Scheme = "wss"
	case "http":
		parsed.Scheme = "ws"
	default:
		return "", fmt.Errorf("host: API URL scheme must be https or http")
	}
	basePath := strings.TrimRight(parsed.Path, "/")
	parsed.Path = basePath + "/v1/host/connect"
	parsed.RawPath = ""
	return parsed.String(), nil
}
