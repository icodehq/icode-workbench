package provider

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"
)

// MaterializerOptions configures generated provider files. Root is the host's
// provider-runtime directory; HomeDir is only used to discover seed files.
type MaterializerOptions struct {
	Root    string
	HomeDir string
	Env     []string
}

// Materializer writes Pi's stable config home and removes only marker-owned
// homes. It is safe for concurrent use.
type Materializer struct {
	root    string
	homeDir string
	env     []string
	mu      sync.Mutex
}

func NewMaterializer(opts MaterializerOptions) (*Materializer, error) {
	if !validAbsolutePath(opts.Root) {
		return nil, &OptionsError{Field: "Root", Reason: "must be an absolute path without control characters"}
	}
	if opts.HomeDir != "" && !validAbsolutePath(opts.HomeDir) {
		return nil, &OptionsError{Field: "HomeDir", Reason: "must be an absolute path without control characters"}
	}
	homeDir := ""
	if opts.HomeDir != "" {
		homeDir = filepath.Clean(opts.HomeDir)
	}
	return &Materializer{
		root:    filepath.Clean(opts.Root),
		homeDir: homeDir,
		env:     cloneStrings(opts.Env),
	}, nil
}

// Materialize validates cfg and plan and returns the final launch overlay.
func (m *Materializer) Materialize(cfg Config, plan *Plan) (LaunchSpec, error) {
	if err := cfg.Validate(); err != nil {
		return LaunchSpec{}, err
	}
	if plan == nil {
		return LaunchSpec{}, ErrInvalidPlan
	}
	if plan.fingerprint != configFingerprint(cfg) {
		return LaunchSpec{}, ErrPlanMismatch
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if plan.home == nil {
		return LaunchSpec{Args: cloneStrings(plan.args), Env: cloneEnv(plan.env)}, nil
	}
	return m.materializeHome(cfg, plan)
}

// Remove deletes a marker-owned Pi home. It validates only the ID so cleanup
// still works after the key is deleted.
func (m *Materializer) Remove(cfg Config) error {
	if !providerIDPattern.MatchString(cfg.ID) {
		return configError("ID", "must match prv_<safe-segment>")
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	providerDir := filepath.Join(m.root, cfg.ID)
	if !containedUnder(m.root, providerDir) {
		return &MaterializeError{Path: providerDir, Err: ErrUnsafePath}
	}
	info, err := os.Lstat(providerDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return &MaterializeError{Path: providerDir, Err: err}
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return &MaterializeError{Path: providerDir, Err: ErrUnsafePath}
	}

	home := filepath.Join(providerDir, "home")
	owner, ok := readMarker(home)
	if !ok || owner != cfg.ID {
		return nil
	}
	if err := os.RemoveAll(home); err != nil {
		return &MaterializeError{Path: home, Err: err}
	}
	_ = os.Remove(providerDir)
	return nil
}

func (m *Materializer) materializeHome(cfg Config, plan *Plan) (LaunchSpec, error) {
	providerDir := filepath.Join(m.root, cfg.ID)
	if !containedUnder(m.root, providerDir) {
		return LaunchSpec{}, &MaterializeError{Path: providerDir, Err: ErrUnsafePath}
	}
	if err := ensureDirectory(providerDir); err != nil {
		return LaunchSpec{}, &MaterializeError{Path: providerDir, Err: err}
	}
	home := filepath.Join(providerDir, "home")
	if !containedUnder(providerDir, home) {
		return LaunchSpec{}, &MaterializeError{Path: home, Err: ErrUnsafePath}
	}
	if err := ensureDirectory(home); err != nil {
		return LaunchSpec{}, &MaterializeError{Path: home, Err: err}
	}

	if seed := plan.home.seed; seed != nil {
		for _, entry := range seed.copy {
			source, ok := resolveSeedSource(entry.source, m.homeDir, m.env)
			if !ok || sourceInsideHome(source, home) {
				continue
			}
			target, err := safeRelative(entry.target)
			if err != nil {
				return LaunchSpec{}, &MaterializeError{Path: entry.target, Err: err}
			}
			target = filepath.Join(home, target)
			_ = copyFileAtomic(target, source, 0o600, maxSeedFileBytes)
		}
		for _, entry := range seed.link {
			source, ok := resolveSeedSource(entry.source, m.homeDir, m.env)
			if !ok || sourceInsideHome(source, home) {
				continue
			}
			target, err := safeRelative(entry.target)
			if err != nil {
				return LaunchSpec{}, &MaterializeError{Path: entry.target, Err: err}
			}
			target = filepath.Join(home, target)
			if _, err := os.Lstat(target); err == nil {
				continue
			}
			if err := os.Symlink(source, target); err != nil {
				if copyErr := copyDirBounded(target, source); copyErr != nil {
					_ = os.RemoveAll(target)
				}
			}
		}
	}

	if err := writeMarker(home, cfg.ID); err != nil {
		return LaunchSpec{}, &MaterializeError{Path: filepath.Join(home, generatedMarker), Err: err}
	}

	for _, file := range plan.home.files {
		relative, err := safeRelative(file.relativePath)
		if err != nil {
			return LaunchSpec{}, &MaterializeError{Path: file.relativePath, Err: err}
		}
		target := filepath.Join(home, relative)
		if !containedUnder(home, target) {
			return LaunchSpec{}, &MaterializeError{Path: target, Err: ErrUnsafePath}
		}
		contents := file.contents
		if seed := plan.home.seed; seed != nil && seed.merge != nil && seed.merge.target == file.relativePath {
			if source, ok := resolveSeedSource(seed.merge.source, m.homeDir, m.env); ok && !sourceInsideHome(source, home) {
				if seedData, ok := readSeedFile(source); ok {
					if merged, ok := mergeModelsJSON(seedData, seed.merge.generated); ok {
						contents = merged
					}
				}
			}
		}
		mode := file.mode
		if mode == 0 {
			mode = 0o600
		}
		if err := writeFileAtomic(target, contents, mode); err != nil {
			return LaunchSpec{}, &MaterializeError{Path: target, Err: err}
		}
	}

	env := cloneEnv(plan.env)
	env[plan.home.pathEnv] = home
	return LaunchSpec{Args: cloneStrings(plan.args), Env: env}, nil
}

func ensureDirectory(path string) error {
	info, err := os.Lstat(path)
	if err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return ErrUnsafePath
		}
		return nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return os.MkdirAll(path, 0o700)
}

func validAbsolutePath(value string) bool {
	if value == "" || !filepath.IsAbs(value) || !utf8.ValidString(value) {
		return false
	}
	for i := 0; i < len(value); i++ {
		if value[i] < 0x20 || value[i] == 0x7f {
			return false
		}
	}
	return true
}

func containedUnder(root, path string) bool {
	relative, err := filepath.Rel(root, path)
	if err != nil || filepath.IsAbs(relative) {
		return false
	}
	return relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func safeRelative(value string) (string, error) {
	normalized := strings.ReplaceAll(value, `\`, "/")
	if normalized == "" || strings.HasPrefix(normalized, "/") || strings.ContainsRune(normalized, 0) {
		return "", ErrUnsafePath
	}
	for _, segment := range strings.Split(normalized, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return "", ErrUnsafePath
		}
	}
	return filepath.FromSlash(normalized), nil
}
