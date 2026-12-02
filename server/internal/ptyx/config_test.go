package ptyx

import (
	"errors"
	"runtime"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func TestNormalizeConfigDefaults(t *testing.T) {
	cfg, err := normalizeConfig(Config{
		Argv: []string{"sh", "-l"},
		Dir:  t.TempDir(),
		Env:  []string{},
	})
	if err != nil {
		t.Fatalf("normalizeConfig: %v", err)
	}
	if cfg.Cols != defaultCols || cfg.Rows != defaultRows {
		t.Fatalf("size = %dx%d, want %dx%d", cfg.Cols, cfg.Rows, defaultCols, defaultRows)
	}
	if runtime.GOOS != "windows" {
		term, ok := execx.LookupEnv(cfg.Env, "TERM")
		if !ok || term != "xterm-256color" {
			t.Fatalf("TERM = %q, %v; want xterm-256color", term, ok)
		}
	}
}

func TestNormalizeConfigKeepsTERM(t *testing.T) {
	cfg, err := normalizeConfig(Config{
		Argv: []string{"sh"},
		Dir:  t.TempDir(),
		Env:  []string{"TERM=screen-256color"},
	})
	if err != nil {
		t.Fatalf("normalizeConfig: %v", err)
	}
	if term, _ := execx.LookupEnv(cfg.Env, "TERM"); term != "screen-256color" {
		t.Fatalf("TERM = %q, want screen-256color", term)
	}
}

func TestNormalizeConfigNilEnvUsesHostEnv(t *testing.T) {
	cfg, err := normalizeConfig(Config{Argv: []string{"sh"}, Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("normalizeConfig: %v", err)
	}
	if len(cfg.Env) == 0 {
		t.Fatal("nil Env did not inherit the host environment")
	}
}

func TestNormalizeConfigDimensions(t *testing.T) {
	cfg, err := normalizeConfig(Config{
		Argv: []string{"sh"},
		Dir:  t.TempDir(),
		Env:  []string{},
		Cols: 120,
	})
	if err != nil {
		t.Fatalf("normalizeConfig: %v", err)
	}
	if cfg.Cols != 120 || cfg.Rows != defaultRows {
		t.Fatalf("size = %dx%d, want 120x%d", cfg.Cols, cfg.Rows, defaultRows)
	}
}

func TestNormalizeConfigRejectsInvalid(t *testing.T) {
	dir := t.TempDir()
	tests := []struct {
		name  string
		cfg   Config
		field string
	}{
		{"no argv", Config{Dir: dir}, "Argv"},
		{"empty argv0", Config{Argv: []string{""}, Dir: dir}, "Argv[0]"},
		{"nul arg", Config{Argv: []string{"sh", "a\x00b"}, Dir: dir}, "Argv"},
		{"empty dir", Config{Argv: []string{"sh"}}, "Dir"},
		{"relative dir", Config{Argv: []string{"sh"}, Dir: "relative"}, "Dir"},
		{"nul dir", Config{Argv: []string{"sh"}, Dir: dir + "\x00"}, "Dir"},
		{"nul env", Config{Argv: []string{"sh"}, Dir: dir, Env: []string{"A\x00=1"}}, "Env"},
		{"cols too large", Config{Argv: []string{"sh"}, Dir: dir, Cols: 1001}, "Cols"},
		{"rows too large", Config{Argv: []string{"sh"}, Dir: dir, Rows: 1001}, "Rows"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := normalizeConfig(tc.cfg)
			if !errors.Is(err, ErrInvalidConfig) {
				t.Fatalf("err = %v, want ErrInvalidConfig", err)
			}
			var configErr *ConfigError
			if !errors.As(err, &configErr) {
				t.Fatalf("err = %T, want *ConfigError", err)
			}
			if configErr.Field != tc.field {
				t.Fatalf("Field = %q, want %q", configErr.Field, tc.field)
			}
		})
	}
}

func TestNormalizeConfigCopiesInputs(t *testing.T) {
	argv := []string{"sh", "-l"}
	env := []string{"TERM=screen", "A=1"}
	cfg, err := normalizeConfig(Config{Argv: argv, Dir: t.TempDir(), Env: env})
	if err != nil {
		t.Fatalf("normalizeConfig: %v", err)
	}
	argv[0] = "changed"
	env[0] = "TERM=changed"
	if cfg.Argv[0] != "sh" {
		t.Fatalf("normalized Argv was mutated: %q", cfg.Argv[0])
	}
	if term, _ := execx.LookupEnv(cfg.Env, "TERM"); term != "screen" {
		t.Fatalf("normalized Env was mutated: TERM=%q", term)
	}
}

func TestValidateDimensions(t *testing.T) {
	if err := validateDimensions(1, 1); err != nil {
		t.Fatalf("validateDimensions(1,1): %v", err)
	}
	if err := validateDimensions(1000, 1000); err != nil {
		t.Fatalf("validateDimensions(1000,1000): %v", err)
	}
	for _, tc := range [][2]uint16{{0, 24}, {80, 0}, {1001, 24}, {80, 1001}} {
		if err := validateDimensions(tc[0], tc[1]); !errors.Is(err, ErrInvalidConfig) {
			t.Fatalf("validateDimensions(%d,%d) = %v, want ErrInvalidConfig", tc[0], tc[1], err)
		}
	}
}
