package provider

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

var providerIDPattern = regexp.MustCompile(`^prv_[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

var (
	authTokenStyle = "auth_token"
	apiKeyStyle    = "api_key"
)

// Config is a runtime-only provider configuration. APIKey is an opaque Secret;
// do not persist a Config.
type Config struct {
	ID        string
	Harness   Harness
	Name      string
	BaseURL   string
	Model     string
	AuthStyle string
	APIKey    Secret
}

// Validate checks a Config without mutating it. Errors name fields and reasons
// only; they never include the key.
func (c Config) Validate() error {
	if !providerIDPattern.MatchString(c.ID) {
		return configError("ID", "must match prv_<safe-segment>")
	}
	if !Supported(c.Harness) {
		return configError("Harness", "unsupported harness")
	}

	name := strings.TrimSpace(c.Name)
	if name == "" || len(name) > 80 {
		return configError("Name", "must be 1-80 bytes")
	}
	if err := validateText("Name", name); err != nil {
		return err
	}

	if c.BaseURL == "" || len(c.BaseURL) > 2048 {
		return configError("BaseURL", "must be 1-2048 bytes")
	}
	if strings.TrimSpace(c.BaseURL) != c.BaseURL {
		return configError("BaseURL", "must not have leading or trailing whitespace")
	}
	if err := validateText("BaseURL", c.BaseURL); err != nil {
		return err
	}
	parsed, err := url.Parse(c.BaseURL)
	if err != nil {
		return configError("BaseURL", "must be a valid URL")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return configError("BaseURL", "scheme must be http or https")
	}
	if parsed.Host == "" {
		return configError("BaseURL", "must include a host")
	}
	if parsed.User != nil {
		return configError("BaseURL", "must not include userinfo")
	}
	if parsed.RawQuery != "" {
		return configError("BaseURL", "must not include a query")
	}
	if parsed.Fragment != "" || parsed.RawFragment != "" {
		return configError("BaseURL", "must not include a fragment")
	}

	if c.Model == "" || len(c.Model) > 200 {
		return configError("Model", "must be 1-200 bytes")
	}
	if strings.TrimSpace(c.Model) != c.Model {
		return configError("Model", "must not have leading or trailing whitespace")
	}
	if err := validateText("Model", c.Model); err != nil {
		return err
	}

	if !c.APIKey.Set() {
		return configError("APIKey", "must be set")
	}
	if len(c.APIKey.reveal()) > 4096 {
		return configError("APIKey", "must be at most 4096 bytes")
	}
	if err := validateText("APIKey", c.APIKey.reveal()); err != nil {
		return err
	}

	switch c.Harness {
	case Claude:
		if c.AuthStyle != "" && c.AuthStyle != authTokenStyle && c.AuthStyle != apiKeyStyle {
			return configError("AuthStyle", "must be auth_token or api_key")
		}
	default:
		if c.AuthStyle != "" {
			return configError("AuthStyle", "must be empty for this harness")
		}
	}
	return nil
}

// Metadata returns the safe API/UI view. AuthStyle is the effective style.
func (c Config) Metadata() Metadata {
	return Metadata{
		ID:        c.ID,
		Harness:   c.Harness,
		Name:      strings.TrimSpace(c.Name),
		BaseURL:   c.BaseURL,
		Model:     c.Model,
		AuthStyle: c.effectiveAuthStyle(),
		HasKey:    c.APIKey.Set(),
	}
}

// String redacts the key; other fields are safe to display.
func (c Config) String() string {
	return fmt.Sprintf(
		"provider.Config{ID:%q Harness:%q Name:%q BaseURL:%q Model:%q AuthStyle:%q APIKey:%s}",
		c.ID, c.Harness, strings.TrimSpace(c.Name), c.BaseURL, c.Model, c.AuthStyle, c.APIKey,
	)
}

func (c Config) effectiveAuthStyle() string {
	if c.Harness == Claude && c.AuthStyle == "" {
		return authTokenStyle
	}
	return c.AuthStyle
}

func configError(field, reason string) error {
	return &ConfigError{Field: field, Reason: reason}
}

func validateText(field, value string) error {
	if !utf8.ValidString(value) {
		return configError(field, "must be valid UTF-8")
	}
	for i := 0; i < len(value); i++ {
		if value[i] < 0x20 || value[i] == 0x7f {
			return configError(field, "must not contain control characters")
		}
	}
	return nil
}
