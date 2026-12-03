package provider

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSecretGoString(t *testing.T) {
	const key = "sk-go-string-123456"
	if got := NewSecret(key).GoString(); strings.Contains(got, key) || got != redacted {
		t.Errorf("GoString = %q", got)
	}
}

func TestPlanGoString(t *testing.T) {
	cfg := validConfig(Claude)
	plan := buildPlan(t, cfg)
	if got := plan.GoString(); strings.Contains(got, cfg.APIKey.reveal()) {
		t.Errorf("Plan.GoString leaked key: %q", got)
	}
	var nilPlan *Plan
	if got := nilPlan.GoString(); got == "" {
		t.Error("nil Plan GoString is empty")
	}
}

func TestLaunchSpecHelpers(t *testing.T) {
	const key = "sk-launchspec-123456"
	cfg := validConfig(Claude)
	cfg.APIKey = NewSecret(key)
	plan := buildPlan(t, cfg)
	mat := testMaterializer(t, t.TempDir(), "", nil)
	spec, err := mat.Materialize(cfg, plan)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(spec.GoString(), key) {
		t.Error("LaunchSpec.GoString leaked key")
	}
	if strings.Contains(spec.Env.GoString(), key) {
		t.Error("Env.GoString leaked key")
	}
	redactedEnv := spec.RedactedEnv()
	if redactedEnv["ANTHROPIC_AUTH_TOKEN"] != redacted {
		t.Errorf("RedactedEnv = %#v", redactedEnv)
	}
	data, err := spec.Env.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), key) {
		t.Errorf("Env JSON leaked key: %s", data)
	}
}

func TestErrors(t *testing.T) {
	options := &OptionsError{Field: "Root", Reason: "bad"}
	if !errors.Is(options, ErrInvalidOptions) {
		t.Error("OptionsError does not match ErrInvalidOptions")
	}
	if !strings.Contains(options.Error(), "Root") {
		t.Errorf("OptionsError = %q", options.Error())
	}
	materialize := &MaterializeError{Path: "/x", Err: os.ErrPermission}
	if !errors.Is(materialize, ErrMaterialize) {
		t.Error("MaterializeError does not match ErrMaterialize")
	}
	if !errors.Is(materialize, os.ErrPermission) {
		t.Error("MaterializeError does not unwrap")
	}
	if !strings.Contains(materialize.Error(), "/x") {
		t.Errorf("MaterializeError = %q", materialize.Error())
	}
}

func TestSafeRelativeAndContainment(t *testing.T) {
	if _, err := safeRelative(""); !errors.Is(err, ErrUnsafePath) {
		t.Error("empty relative path accepted")
	}
	if _, err := safeRelative("/abs"); !errors.Is(err, ErrUnsafePath) {
		t.Error("absolute relative path accepted")
	}
	if _, err := safeRelative("a/../b"); !errors.Is(err, ErrUnsafePath) {
		t.Error("traversal accepted")
	}
	if got, err := safeRelative(`a\b`); err != nil || got != filepath.Join("a", "b") {
		t.Errorf("safeRelative = %q, %v", got, err)
	}
	root := t.TempDir()
	if !containedUnder(root, filepath.Join(root, "a")) {
		t.Error("contained path rejected")
	}
	if containedUnder(root, filepath.Join(root, "..")) {
		t.Error("parent path accepted")
	}
}

func TestCopyDirBounded(t *testing.T) {
	src := t.TempDir()
	if err := os.MkdirAll(filepath.Join(src, "nested"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "nested", "file.txt"), []byte("content"), 0o600); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(t.TempDir(), "copy")
	if err := copyDirBounded(dst, src); err != nil {
		t.Fatalf("copyDirBounded: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dst, "nested", "file.txt"))
	if err != nil || string(data) != "content" {
		t.Fatalf("copied file = %q, %v", data, err)
	}
}

func TestLookupEnvValue(t *testing.T) {
	if got := lookupEnvValue([]string{"NOEQUALS", "A=1"}, "A"); got != "1" {
		t.Errorf("lookupEnvValue = %q", got)
	}
	if got := lookupEnvValue([]string{"A=1"}, "B"); got != "" {
		t.Errorf("missing env = %q", got)
	}
}

func TestClaudeProbeURL(t *testing.T) {
	if got := claudeProbeURL("https://host"); got != "https://host/v1/messages" {
		t.Errorf("claudeProbeURL = %q", got)
	}
	if got := claudeProbeURL("https://host/v1/"); got != "https://host/v1/messages" {
		t.Errorf("claudeProbeURL v1 = %q", got)
	}
}

func TestProbeResultJSONStatusZero(t *testing.T) {
	data, err := json.Marshal(ProbeResult{Code: ProbeTimeout, Latency: 1500 * 1000 * 1000})
	if err != nil {
		t.Fatal(err)
	}
	var value map[string]any
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	if value["status"] != float64(0) || value["latencyMs"] != float64(1500) {
		t.Errorf("JSON = %s", data)
	}
}
