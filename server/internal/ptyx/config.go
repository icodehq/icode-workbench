package ptyx

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

const (
	defaultCols  = 80
	defaultRows  = 24
	maxDimension = 1000
)

// Config describes one PTY child. Argv[0] may be a bare name or a path; ptyx
// resolves it using Env exactly as execx does. Env is the child's full
// environment (nil means os.Environ(); an explicit empty slice means an empty
// child environment); on Unix, TERM defaults to xterm-256color when the caller
// does not provide one. Cols/Rows zero means 80x24; values above 1000 are
// rejected (ConPTY uses int16 coordinates).
type Config struct {
	Argv []string
	Dir  string
	Env  []string

	Cols uint16
	Rows uint16
}

// normalizeConfig validates cfg and returns a copy with defaults applied. It
// never mutates the caller's slices.
func normalizeConfig(cfg Config) (Config, error) {
	if len(cfg.Argv) == 0 {
		return Config{}, invalidConfig("Argv", "must not be empty")
	}
	for i, arg := range cfg.Argv {
		if i == 0 && arg == "" {
			return Config{}, invalidConfig("Argv[0]", "must not be empty")
		}
		if strings.IndexByte(arg, 0) >= 0 {
			return Config{}, invalidConfig("Argv", "must not contain NUL")
		}
	}
	if cfg.Dir == "" {
		return Config{}, invalidConfig("Dir", "must not be empty")
	}
	if !filepath.IsAbs(cfg.Dir) {
		return Config{}, invalidConfig("Dir", "must be absolute")
	}
	if strings.IndexByte(cfg.Dir, 0) >= 0 {
		return Config{}, invalidConfig("Dir", "must not contain NUL")
	}

	env := cfg.Env
	if env == nil {
		env = os.Environ()
	} else {
		// Keep a non-nil empty slice non-nil: go-pty treats a nil Env as
		// "inherit the host environment", but an explicit empty Env means an
		// empty child environment.
		env = make([]string, len(cfg.Env))
		copy(env, cfg.Env)
	}
	for _, entry := range env {
		if strings.IndexByte(entry, 0) >= 0 {
			return Config{}, invalidConfig("Env", "must not contain NUL")
		}
	}
	if runtime.GOOS != "windows" {
		if value, ok := execx.LookupEnv(env, "TERM"); !ok || value == "" {
			env = execx.MergeEnv(env, map[string]string{"TERM": "xterm-256color"})
		}
	}

	cols, err := dimension("Cols", cfg.Cols, defaultCols)
	if err != nil {
		return Config{}, err
	}
	rows, err := dimension("Rows", cfg.Rows, defaultRows)
	if err != nil {
		return Config{}, err
	}
	return Config{
		Argv: append([]string(nil), cfg.Argv...),
		Dir:  cfg.Dir,
		Env:  env,
		Cols: cols,
		Rows: rows,
	}, nil
}

// validateDimensions checks an explicit resize. Unlike Config dimensions, a
// resize has no default.
func validateDimensions(cols, rows uint16) error {
	if cols == 0 || cols > maxDimension {
		return invalidConfig("Cols", "must be between 1 and 1000")
	}
	if rows == 0 || rows > maxDimension {
		return invalidConfig("Rows", "must be between 1 and 1000")
	}
	return nil
}

func dimension(field string, value, fallback uint16) (uint16, error) {
	if value == 0 {
		return fallback, nil
	}
	if value > maxDimension {
		return 0, invalidConfig(field, "must be at most 1000")
	}
	return value, nil
}

func invalidConfig(field, reason string) *ConfigError {
	return &ConfigError{Field: field, Reason: reason}
}
