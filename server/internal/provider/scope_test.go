package provider

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMaterializeScopedCleanup(t *testing.T) {
	root := t.TempDir()
	mat, err := NewMaterializer(MaterializerOptions{Root: root, NoSeed: true})
	if err != nil {
		t.Fatal(err)
	}
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	matResult, err := mat.MaterializeScoped(cfg, plan, "inc_test")
	if err != nil {
		t.Fatalf("MaterializeScoped: %v", err)
	}
	if matResult.Close == nil {
		t.Fatal("scoped materialization has no cleanup")
	}
	home := filepath.Join(root, "ephemeral", "inc_test", "home")
	if got := matResult.Spec.Env["PI_CODING_AGENT_DIR"]; got != home {
		t.Fatalf("PI_CODING_AGENT_DIR = %q, want %q", got, home)
	}
	data, err := os.ReadFile(filepath.Join(home, "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "$ICODE_PROVIDER_API_KEY") {
		t.Fatal("models.json does not reference the env key")
	}
	if strings.Contains(string(data), cfg.APIKey.reveal()) {
		t.Fatal("models.json contains the key")
	}
	if err := matResult.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := os.Stat(filepath.Dir(home)); !os.IsNotExist(err) {
		t.Fatalf("scoped home survived cleanup: %v", err)
	}
	if err := matResult.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
}

func TestMaterializeScopedNoSeed(t *testing.T) {
	root := t.TempDir()
	homeDir := t.TempDir()
	seedDir := filepath.Join(homeDir, ".pi", "agent")
	if err := os.MkdirAll(filepath.Join(seedDir, "extensions"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, contents := range map[string]string{
		"auth.json":     `{"token":"auth"}`,
		"settings.json": `{"theme":"dark"}`,
		"models.json":   `{"providers":{"other":{"baseUrl":"https://other"}}}`,
	} {
		if err := os.WriteFile(filepath.Join(seedDir, name), []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(seedDir, "extensions", "ext.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	mat, err := NewMaterializer(MaterializerOptions{Root: root, HomeDir: homeDir, Env: []string{"PI_CODING_AGENT_DIR=" + seedDir}, NoSeed: true})
	if err != nil {
		t.Fatal(err)
	}
	cfg := validConfig(Pi)
	matResult, err := mat.MaterializeScoped(cfg, buildPlan(t, cfg), "inc_noseed")
	if err != nil {
		t.Fatal(err)
	}
	defer matResult.Close()
	home := matResult.Spec.Env["PI_CODING_AGENT_DIR"]
	for _, name := range []string{"auth.json", "settings.json", "extensions"} {
		if _, err := os.Stat(filepath.Join(home, name)); !os.IsNotExist(err) {
			t.Fatalf("%s was seeded: %v", name, err)
		}
	}
	data, err := os.ReadFile(filepath.Join(home, "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "other") {
		t.Fatal("models.json merged host providers")
	}
}

func TestSweepRemovesOwnedHomesOnly(t *testing.T) {
	root := t.TempDir()
	mat, err := NewMaterializer(MaterializerOptions{Root: root, NoSeed: true})
	if err != nil {
		t.Fatal(err)
	}
	cfg := validConfig(Pi)
	plan := buildPlan(t, cfg)
	scoped, err := mat.MaterializeScoped(cfg, plan, "inc_sweep")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mat.Materialize(cfg, plan); err != nil {
		t.Fatal(err)
	}
	unknown := filepath.Join(root, "prv_unknown", "home")
	if err := os.MkdirAll(unknown, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(unknown, "keep.txt"), []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := mat.Sweep(context.Background()); err != nil {
		t.Fatalf("Sweep: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "ephemeral")); !os.IsNotExist(err) {
		t.Fatalf("ephemeral root survived: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, cfg.ID)); !os.IsNotExist(err) {
		t.Fatalf("legacy stable home survived: %v", err)
	}
	if _, err := os.Stat(filepath.Join(unknown, "keep.txt")); err != nil {
		t.Fatalf("unknown home removed: %v", err)
	}
	_ = scoped
}
