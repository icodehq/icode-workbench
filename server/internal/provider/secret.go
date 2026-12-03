package provider

import (
	"fmt"
	"io"
	"log/slog"
)

const redacted = "[redacted]"

// Secret holds an API key without exposing it through formatting, JSON, text,
// or structured logging. Recipes and probe headers read it in-package.
type Secret struct {
	value string
}

// NewSecret wraps a plaintext API key.
func NewSecret(value string) Secret { return Secret{value: value} }

// Set reports whether the secret has a non-empty value.
func (s Secret) Set() bool { return s.value != "" }

// String never exposes the value.
func (s Secret) String() string { return redacted }

// GoString covers %#v, which would otherwise print the unexported field.
func (s Secret) GoString() string { return redacted }

// Format covers %v, %+v, %s, %q, and the other fmt verbs.
func (s Secret) Format(f fmt.State, _ rune) {
	_, _ = io.WriteString(f, redacted)
}

// MarshalJSON is intentionally lossy: secrets must not be persisted or exposed.
func (s Secret) MarshalJSON() ([]byte, error) { return []byte(`"` + redacted + `"`), nil }

// MarshalText is intentionally lossy.
func (s Secret) MarshalText() ([]byte, error) { return []byte(redacted), nil }

// LogValue redacts structured log values.
func (s Secret) LogValue() slog.Value { return slog.StringValue(redacted) }

// Reveal returns the plaintext secret. Only the credential storage and host
// transport layers may call it; never log, format, or persist the result
// outside encrypted storage.
func (s Secret) Reveal() string { return s.value }

func (s Secret) reveal() string { return s.value }
