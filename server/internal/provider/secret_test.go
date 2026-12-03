package provider

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

func TestSecretRedaction(t *testing.T) {
	const key = "sk-test-1234567890"
	secret := NewSecret(key)

	verbs := []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%d"}
	for _, verb := range verbs {
		got := fmt.Sprintf(verb, secret)
		if strings.Contains(got, key) {
			t.Errorf("fmt %s leaked the key: %q", verb, got)
		}
		if !strings.Contains(got, redacted) {
			t.Errorf("fmt %s = %q, want redacted marker", verb, got)
		}
	}

	data, err := json.Marshal(struct {
		Key Secret `json:"key"`
	}{Key: secret})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), key) || !strings.Contains(string(data), redacted) {
		t.Errorf("JSON = %q, want redacted", data)
	}

	text, err := secret.MarshalText()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(text), key) || string(text) != redacted {
		t.Errorf("MarshalText = %q, want %q", text, redacted)
	}

	var logBuf bytes.Buffer
	slog.New(slog.NewTextHandler(&logBuf, nil)).Info("probe", "key", secret)
	if strings.Contains(logBuf.String(), key) || !strings.Contains(logBuf.String(), redacted) {
		t.Errorf("slog = %q, want redacted", logBuf.String())
	}
}

func TestSecretSet(t *testing.T) {
	if (Secret{}).Set() {
		t.Error("zero Secret reports Set")
	}
	if !NewSecret("x").Set() {
		t.Error("non-empty Secret reports unset")
	}
	if got := (Secret{}).String(); got != redacted {
		t.Errorf("zero Secret String = %q", got)
	}
}

func TestConfigAndLaunchSpecRedaction(t *testing.T) {
	const key = "sk-config-redaction-123"
	cfg := validConfig(Claude)
	cfg.APIKey = NewSecret(key)
	plan, err := Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	materializer, err := NewMaterializer(MaterializerOptions{Root: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	spec, err := materializer.Materialize(cfg, plan)
	if err != nil {
		t.Fatal(err)
	}

	values := []string{
		fmt.Sprintf("%v", cfg),
		fmt.Sprintf("%+v", cfg),
		fmt.Sprintf("%#v", cfg),
		fmt.Sprintf("%v", plan),
		fmt.Sprintf("%+v", plan),
		fmt.Sprintf("%#v", plan),
		fmt.Sprintf("%v", spec),
		fmt.Sprintf("%+v", spec),
		fmt.Sprintf("%#v", spec),
	}
	for _, value := range values {
		if strings.Contains(value, key) {
			t.Errorf("redacted value leaked the key: %q", value)
		}
	}

	for _, value := range []any{cfg, spec} {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), key) {
			t.Errorf("JSON leaked the key: %s", data)
		}
	}
}
