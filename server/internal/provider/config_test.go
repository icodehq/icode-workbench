package provider

import (
	"errors"
	"strings"
	"testing"
)

func validConfig(h Harness) Config {
	return Config{
		ID:      "prv_abc123",
		Harness: h,
		Name:    "Test Provider",
		BaseURL: "https://api.example.com",
		Model:   "model-x",
		APIKey:  NewSecret("sk-test-123456"),
	}
}

func TestConfigValidate(t *testing.T) {
	for _, harness := range Harnesses() {
		if err := validConfig(harness).Validate(); err != nil {
			t.Errorf("%s valid config rejected: %v", harness, err)
		}
	}

	claude := validConfig(Claude)
	claude.AuthStyle = authTokenStyle
	if err := claude.Validate(); err != nil {
		t.Errorf("claude auth_token rejected: %v", err)
	}
	claude.AuthStyle = apiKeyStyle
	if err := claude.Validate(); err != nil {
		t.Errorf("claude api_key rejected: %v", err)
	}

	tests := []struct {
		name   string
		mutate func(*Config)
	}{
		{"empty ID", func(c *Config) { c.ID = "" }},
		{"ID without prefix", func(c *Config) { c.ID = "abc123" }},
		{"ID traversal", func(c *Config) { c.ID = "prv_../x" }},
		{"ID slash", func(c *Config) { c.ID = "prv_a/b" }},
		{"ID backslash", func(c *Config) { c.ID = `prv_a\b` }},
		{"ID control", func(c *Config) { c.ID = "prv_a\x00b" }},
		{"ID too long", func(c *Config) { c.ID = "prv_" + strings.Repeat("a", 65) }},
		{"unsupported harness", func(c *Config) { c.Harness = "unknown" }},
		{"empty name", func(c *Config) { c.Name = "" }},
		{"blank name", func(c *Config) { c.Name = "   " }},
		{"long name", func(c *Config) { c.Name = strings.Repeat("a", 81) }},
		{"name control", func(c *Config) { c.Name = "a\x00b" }},
		{"empty URL", func(c *Config) { c.BaseURL = "" }},
		{"ftp URL", func(c *Config) { c.BaseURL = "ftp://example.com" }},
		{"URL no host", func(c *Config) { c.BaseURL = "https://" }},
		{"URL userinfo", func(c *Config) { c.BaseURL = "https://user:pass@example.com" }},
		{"URL query", func(c *Config) { c.BaseURL = "https://example.com?x=1" }},
		{"URL fragment", func(c *Config) { c.BaseURL = "https://example.com#frag" }},
		{"URL leading space", func(c *Config) { c.BaseURL = " https://example.com" }},
		{"URL trailing space", func(c *Config) { c.BaseURL = "https://example.com " }},
		{"URL unparseable", func(c *Config) { c.BaseURL = "not a url" }},
		{"URL too long", func(c *Config) { c.BaseURL = "https://example.com/" + strings.Repeat("a", 2048) }},
		{"empty model", func(c *Config) { c.Model = "" }},
		{"blank model", func(c *Config) { c.Model = "   " }},
		{"long model", func(c *Config) { c.Model = strings.Repeat("a", 201) }},
		{"model control", func(c *Config) { c.Model = "a\x00b" }},
		{"model leading space", func(c *Config) { c.Model = " model" }},
		{"empty key", func(c *Config) { c.APIKey = Secret{} }},
		{"long key", func(c *Config) { c.APIKey = NewSecret(strings.Repeat("a", 4097)) }},
		{"key control", func(c *Config) { c.APIKey = NewSecret("a\x00b") }},
		{"claude bad auth style", func(c *Config) { c.Harness = Claude; c.AuthStyle = "bad" }},
		{"codex auth style", func(c *Config) { c.Harness = Codex; c.AuthStyle = authTokenStyle }},
		{"opencode auth style", func(c *Config) { c.Harness = OpenCode; c.AuthStyle = apiKeyStyle }},
		{"pi auth style", func(c *Config) { c.Harness = Pi; c.AuthStyle = authTokenStyle }},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig(Claude)
			tc.mutate(&cfg)
			err := cfg.Validate()
			if err == nil {
				t.Fatalf("Validate() = nil, want error")
			}
			if !errors.Is(err, ErrInvalidConfig) {
				t.Errorf("error = %v, want ErrInvalidConfig", err)
			}
			if cfg.APIKey.Set() && strings.Contains(err.Error(), cfg.APIKey.reveal()) {
				t.Errorf("error leaked the key: %v", err)
			}
		})
	}
}

func TestConfigMetadata(t *testing.T) {
	cfg := validConfig(Claude)
	cfg.Name = "  Claude Provider  "
	cfg.AuthStyle = ""
	meta := cfg.Metadata()
	if meta.Name != "Claude Provider" {
		t.Errorf("Metadata.Name = %q", meta.Name)
	}
	if meta.AuthStyle != authTokenStyle {
		t.Errorf("Metadata.AuthStyle = %q, want %q", meta.AuthStyle, authTokenStyle)
	}
	if !meta.HasKey {
		t.Error("Metadata.HasKey = false")
	}
	if meta.ID != cfg.ID || meta.Harness != cfg.Harness || meta.BaseURL != cfg.BaseURL || meta.Model != cfg.Model {
		t.Errorf("Metadata lost fields: %+v", meta)
	}

	codex := validConfig(Codex)
	if got := codex.Metadata().AuthStyle; got != "" {
		t.Errorf("codex Metadata.AuthStyle = %q, want empty", got)
	}

	cfg.APIKey = Secret{}
	meta = cfg.Metadata()
	if meta.HasKey {
		t.Error("zero key reports HasKey")
	}
}
