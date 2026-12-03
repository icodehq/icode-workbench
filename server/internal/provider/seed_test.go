package provider

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestResolveSeedSource(t *testing.T) {
	envDir := t.TempDir()
	homeDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(envDir, "models.json"), []byte("env"), 0o600); err != nil {
		t.Fatal(err)
	}
	homeSeed := filepath.Join(homeDir, ".pi", "agent")
	if err := os.MkdirAll(homeSeed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(homeSeed, "models.json"), []byte("home"), 0o600); err != nil {
		t.Fatal(err)
	}

	source := seedSource{
		env:         "PI_CODING_AGENT_DIR",
		envSegments: []string{"models.json"},
		homePaths:   [][]string{{".pi", "agent", "models.json"}},
	}

	got, ok := resolveSeedSource(source, homeDir, []string{"PI_CODING_AGENT_DIR=" + envDir})
	if !ok || got != filepath.Join(envDir, "models.json") {
		t.Fatalf("env source = %q, %v", got, ok)
	}

	got, ok = resolveSeedSource(source, homeDir, []string{"PI_CODING_AGENT_DIR=relative"})
	if !ok || got != filepath.Join(homeSeed, "models.json") {
		t.Fatalf("home fallback = %q, %v", got, ok)
	}

	got, ok = resolveSeedSource(source, t.TempDir(), nil)
	if ok || got != "" {
		t.Fatalf("missing source = %q, %v", got, ok)
	}
}

func TestSourceInsideHome(t *testing.T) {
	home := t.TempDir()
	if !sourceInsideHome(filepath.Join(home, "auth.json"), home) {
		t.Error("source inside home not detected")
	}
	if sourceInsideHome(t.TempDir(), home) {
		t.Error("outside source reported inside")
	}
}

func TestMergeValue(t *testing.T) {
	base := map[string]any{
		"providers": map[string]any{
			"other": map[string]any{"baseUrl": "https://other"},
			"icode": map[string]any{"baseUrl": "https://old", "api": "old"},
		},
		"keep": true,
	}
	generated := map[string]any{
		"providers": map[string]any{
			"icode": map[string]any{"baseUrl": "https://new", "apiKey": "secret"},
		},
	}
	merged := mergeValue(base, generated).(map[string]any)
	providers := merged["providers"].(map[string]any)
	if _, ok := providers["other"]; !ok {
		t.Errorf("other provider lost: %#v", providers)
	}
	icode := providers["icode"].(map[string]any)
	if icode["baseUrl"] != "https://new" || icode["api"] != "old" || icode["apiKey"] != "secret" {
		t.Errorf("icode merge = %#v", icode)
	}
	if merged["keep"] != true {
		t.Errorf("keep lost: %#v", merged)
	}
}

func TestMergeValueArrays(t *testing.T) {
	base := []any{
		map[string]any{"id": "a", "value": 1},
		map[string]any{"name": "b", "value": 2},
	}
	generated := []any{
		map[string]any{"id": "a", "value": 10},
		map[string]any{"name": "c", "value": 3},
	}
	merged := mergeValue(base, generated).([]any)
	if len(merged) != 3 {
		t.Fatalf("merged length = %d, want 3", len(merged))
	}
	if merged[0].(map[string]any)["value"] != 10 {
		t.Errorf("id replacement = %#v", merged[0])
	}
	if merged[1].(map[string]any)["name"] != "b" {
		t.Errorf("name entry changed = %#v", merged[1])
	}
	if merged[2].(map[string]any)["name"] != "c" {
		t.Errorf("new entry = %#v", merged[2])
	}
}

func TestMergeValueDeduplicates(t *testing.T) {
	base := []any{"x", map[string]any{"id": "a"}}
	generated := []any{"x", map[string]any{"id": "a"}}
	if got := mergeValue(base, generated); !reflect.DeepEqual(got, base) {
		t.Fatalf("mergeValue = %#v, want %#v", got, base)
	}
}

func TestMarker(t *testing.T) {
	home := t.TempDir()
	if err := writeMarker(home, "prv_test"); err != nil {
		t.Fatal(err)
	}
	owner, ok := readMarker(home)
	if !ok || owner != "prv_test" {
		t.Fatalf("readMarker = %q, %v", owner, ok)
	}
	if err := os.WriteFile(filepath.Join(home, generatedMarker), []byte(`{bad`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, ok := readMarker(home); ok {
		t.Error("malformed marker reported valid")
	}
}

func TestMergeModelsJSON(t *testing.T) {
	seed := []byte(`{"providers":{"other":{"baseUrl":"https://other"}}}`)
	generated := []byte(`{"providers":{"icode":{"baseUrl":"https://icode"}}}`)
	merged, ok := mergeModelsJSON(seed, generated)
	if !ok {
		t.Fatal("mergeModelsJSON failed")
	}
	var value map[string]any
	if err := json.Unmarshal(merged, &value); err != nil {
		t.Fatal(err)
	}
	providers := value["providers"].(map[string]any)
	if _, ok := providers["other"]; !ok {
		t.Errorf("other provider lost: %#v", providers)
	}
	if _, ok := providers["icode"]; !ok {
		t.Errorf("icode provider missing: %#v", providers)
	}
}
