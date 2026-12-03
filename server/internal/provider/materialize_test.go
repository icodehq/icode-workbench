package provider

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func testMaterializer(t *testing.T, root, homeDir string, env []string) *Materializer {
	t.Helper()
	mat, err := NewMaterializer(MaterializerOptions{Root: root, HomeDir: homeDir, Env: env})
	if err != nil {
		t.Fatalf("NewMaterializer: %v", err)
	}
	return mat
}

func TestMaterializeEnvPassthrough(t *testing.T) {
	root := t.TempDir()
	mat := testMaterializer(t, root, "", nil)
	cfg := validConfig(Claude)
	plan := buildPlan(t, cfg)

	spec, err := mat.Materialize(cfg, plan)
	if err != nil {
		t.Fatalf("Materialize: %v", err)
	}
	if len(spec.Args) != 2 || spec.Args[0] != "--model" {
		t.Errorf("args = %v", spec.Args)
	}
	if got := spec.Env["ANTHROPIC_AUTH_TOKEN"]; got != cfg.APIKey.reveal() {
		t.Errorf("env token = %q", got)
	}
	if strings.Contains(spec.String(), cfg.APIKey.reveal()) {
		t.Error("LaunchSpec.String leaked the key")
	}
	if data, err := json.Marshal(spec); err != nil {
		t.Fatal(err)
	} else if strings.Contains(string(data), cfg.APIKey.reveal()) {
		t.Errorf("LaunchSpec JSON leaked the key: %s", data)
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Errorf("env-only materialize wrote files: %v", entries)
	}
}

func TestMaterializePiHome(t *testing.T) {
	root := t.TempDir()
	homeDir := t.TempDir()
	mat := testMaterializer(t, root, homeDir, nil)
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)

	spec, err := mat.Materialize(cfg, plan)
	if err != nil {
		t.Fatalf("Materialize: %v", err)
	}
	home := filepath.Join(root, cfg.ID, "home")
	if got := spec.Env["PI_CODING_AGENT_DIR"]; got != home {
		t.Errorf("PI_CODING_AGENT_DIR = %q, want %q", got, home)
	}
	if info, err := os.Stat(home); err != nil || !info.IsDir() {
		t.Fatalf("home not created: %v", err)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(home)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o700 {
			t.Errorf("home mode = %o, want 700", info.Mode().Perm())
		}
	}
	models := filepath.Join(home, "models.json")
	info, err := os.Stat(models)
	if err != nil {
		t.Fatalf("models.json: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("models.json mode = %o, want 600", info.Mode().Perm())
	}
	var config map[string]any
	data, err := os.ReadFile(models)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatalf("models.json parse: %v", err)
	}
	providerValue := config["providers"].(map[string]any)["icode"].(map[string]any)
	if providerValue["apiKey"] != "$ICODE_PROVIDER_API_KEY" {
		t.Errorf("models.json apiKey = %v", providerValue["apiKey"])
	}
	if got := spec.Env["ICODE_PROVIDER_API_KEY"]; got != cfg.APIKey.reveal() {
		t.Errorf("ICODE_PROVIDER_API_KEY = %q", got)
	}
	if strings.Contains(string(data), cfg.APIKey.reveal()) {
		t.Error("models.json contains the API key")
	}
	if _, err := os.Stat(filepath.Join(home, generatedMarker)); err != nil {
		t.Errorf("marker missing: %v", err)
	}

	if _, err := mat.Materialize(cfg, plan); err != nil {
		t.Fatalf("second Materialize: %v", err)
	}
}

func TestMaterializePiSeedMerge(t *testing.T) {
	root := t.TempDir()
	homeDir := t.TempDir()
	seedDir := filepath.Join(homeDir, ".pi", "agent")
	if err := os.MkdirAll(filepath.Join(seedDir, "extensions"), 0o700); err != nil {
		t.Fatal(err)
	}
	seedModels := `{
  // keep this provider
  "providers": {
    "other": {"baseUrl": "https://other.example.com", "api": "openai-completions"},
    "icode": {"baseUrl": "https://old.example.com", "api": "old"}
  },
  "otherKey": true,
}`
	if err := os.WriteFile(filepath.Join(seedDir, "models.json"), []byte(seedModels), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seedDir, "auth.json"), []byte(`{"token":"auth"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seedDir, "settings.json"), []byte(`{"theme":"dark"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seedDir, "extensions", "ext.txt"), []byte("extension"), 0o600); err != nil {
		t.Fatal(err)
	}

	mat := testMaterializer(t, root, homeDir, nil)
	cfg := validConfig(Pi)
	cfg.BaseURL = "https://pi.example.com/v1/"
	cfg.Model = "pi-model"
	plan := buildPlan(t, cfg)
	if _, err := mat.Materialize(cfg, plan); err != nil {
		t.Fatalf("Materialize: %v", err)
	}

	home := filepath.Join(root, cfg.ID, "home")
	data, err := os.ReadFile(filepath.Join(home, "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	var merged map[string]any
	if err := json.Unmarshal(data, &merged); err != nil {
		t.Fatalf("merged JSON: %v", err)
	}
	providers := merged["providers"].(map[string]any)
	if _, ok := providers["other"]; !ok {
		t.Errorf("other provider lost: %#v", providers)
	}
	icode := providers["icode"].(map[string]any)
	if icode["baseUrl"] != "https://pi.example.com/v1" {
		t.Errorf("icode baseUrl = %v", icode["baseUrl"])
	}
	if merged["otherKey"] != true {
		t.Errorf("otherKey lost: %#v", merged)
	}
	if _, err := os.Stat(filepath.Join(home, "auth.json")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("auth.json must not be seeded: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(home, "settings.json")); err != nil || string(got) != `{"theme":"dark"}` {
		t.Errorf("settings.json = %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(home, "extensions", "ext.txt")); err != nil {
		t.Errorf("extensions seed missing: %v", err)
	}
}

func TestMaterializePiMalformedSeed(t *testing.T) {
	root := t.TempDir()
	homeDir := t.TempDir()
	seedDir := filepath.Join(homeDir, ".pi", "agent")
	if err := os.MkdirAll(seedDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seedDir, "models.json"), []byte(`{not json`), 0o600); err != nil {
		t.Fatal(err)
	}
	mat := testMaterializer(t, root, homeDir, nil)
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	if _, err := mat.Materialize(cfg, plan); err != nil {
		t.Fatalf("Materialize: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(root, cfg.ID, "home", "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	var config map[string]any
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatalf("generated models.json is not JSON: %v", err)
	}
}

func TestMaterializeSeedEnvPrecedence(t *testing.T) {
	root := t.TempDir()
	homeDir := t.TempDir()
	envSeed := t.TempDir()
	if err := os.WriteFile(filepath.Join(envSeed, "models.json"), []byte(`{"providers":{"envprovider":{"baseUrl":"https://env"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	homeSeed := filepath.Join(homeDir, ".pi", "agent")
	if err := os.MkdirAll(homeSeed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(homeSeed, "models.json"), []byte(`{"providers":{"homeprovider":{"baseUrl":"https://home"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	mat := testMaterializer(t, root, homeDir, []string{"PI_CODING_AGENT_DIR=" + envSeed})
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	if _, err := mat.Materialize(cfg, plan); err != nil {
		t.Fatalf("Materialize: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(root, cfg.ID, "home", "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "envprovider") || strings.Contains(string(data), "homeprovider") {
		t.Errorf("env seed did not win: %s", data)
	}
}

func TestMaterializerRemove(t *testing.T) {
	root := t.TempDir()
	mat := testMaterializer(t, root, "", nil)
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	if _, err := mat.Materialize(cfg, plan); err != nil {
		t.Fatal(err)
	}
	if err := mat.Remove(cfg); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, cfg.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("provider dir still exists: %v", err)
	}
	if err := mat.Remove(cfg); err != nil {
		t.Errorf("second Remove: %v", err)
	}
}

func TestMaterializerRemoveRefusesUnmarked(t *testing.T) {
	root := t.TempDir()
	unmarked := filepath.Join(root, "prv_unmarked", "home")
	if err := os.MkdirAll(unmarked, 0o700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(unmarked, generatedMarker)
	if err := os.WriteFile(marker, []byte(`{"managedBy":"someone","providerId":"prv_unmarked"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	mat := testMaterializer(t, root, "", nil)
	if err := mat.Remove(Config{ID: "prv_unmarked"}); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := os.Stat(unmarked); err != nil {
		t.Errorf("unmarked home was removed: %v", err)
	}
}

func TestMaterializerPathSafety(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	if err := os.Symlink(outside, filepath.Join(root, cfg.ID)); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	mat := testMaterializer(t, root, "", nil)
	if _, err := mat.Materialize(cfg, plan); !errors.Is(err, ErrUnsafePath) {
		t.Fatalf("Materialize error = %v, want ErrUnsafePath", err)
	}
}

func TestMaterializerPlanMismatch(t *testing.T) {
	root := t.TempDir()
	mat := testMaterializer(t, root, "", nil)
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	changed := cfg
	changed.Model = "other-model"
	if _, err := mat.Materialize(changed, plan); !errors.Is(err, ErrPlanMismatch) {
		t.Fatalf("Materialize error = %v, want ErrPlanMismatch", err)
	}
	if _, err := mat.Materialize(cfg, nil); !errors.Is(err, ErrInvalidPlan) {
		t.Fatalf("nil plan error = %v, want ErrInvalidPlan", err)
	}
}

func TestNewMaterializerOptions(t *testing.T) {
	tests := []MaterializerOptions{
		{Root: ""},
		{Root: "relative"},
		{Root: t.TempDir(), HomeDir: "relative"},
		{Root: t.TempDir(), HomeDir: "/tmp/\x00bad"},
	}
	for _, opts := range tests {
		if _, err := NewMaterializer(opts); err == nil {
			t.Errorf("NewMaterializer(%+v) = nil error, want failure", opts)
		}
	}
}

func TestMaterializeConcurrent(t *testing.T) {
	root := t.TempDir()
	mat := testMaterializer(t, root, "", nil)
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)

	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := mat.Materialize(cfg, plan); err != nil {
				errs <- err
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}
