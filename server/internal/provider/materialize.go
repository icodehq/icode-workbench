package provider

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"unicode/utf8"
)

// MaterializerOptions configures generated provider files. Root is the host's
// provider-runtime directory; HomeDir is only used to discover seed files.
// NoSeed disables copying or linking host configuration into the generated
// home; icodelet uses it to avoid importing unrelated host credentials.
type MaterializerOptions struct {
	Root    string
	HomeDir string
	Env     []string
	NoSeed  bool
}

// Materializer writes generated provider homes and removes only
// marker-owned directories. It is safe for concurrent use.
type Materializer struct {
	root    string
	homeDir string
	env     []string
	noSeed  bool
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
		noSeed:  opts.NoSeed,
	}, nil
}

// Materialization is one launch overlay plus an optional cleanup. Close is
// idempotent and removes only a marker-owned scoped home.
type Materialization struct {
	Spec  LaunchSpec
	Close func() error
}

var scopePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// Materialize validates cfg and plan and returns the final launch overlay using
// the legacy stable Pi home. It does not return cleanup; prefer
// MaterializeScoped for icodelet launches.
func (m *Materializer) Materialize(cfg Config, plan *Plan) (LaunchSpec, error) {
	mat, err := m.MaterializeScoped(cfg, plan, "")
	return mat.Spec, err
}

// MaterializeScoped writes a per-incarnation home when scope is non-empty and
// returns an idempotent cleanup. An empty scope uses the legacy stable home and
// returns no cleanup.
func (m *Materializer) MaterializeScoped(cfg Config, plan *Plan, scope string) (Materialization, error) {
	if err := cfg.Validate(); err != nil {
		return Materialization{}, err
	}
	if plan == nil {
		return Materialization{}, ErrInvalidPlan
	}
	if plan.fingerprint != configFingerprint(cfg) {
		return Materialization{}, ErrPlanMismatch
	}
	if scope != "" && !scopePattern.MatchString(scope) {
		return Materialization{}, &OptionsError{Field: "Scope", Reason: "must be a safe segment"}
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if plan.home == nil {
		return Materialization{Spec: LaunchSpec{Args: cloneStrings(plan.args), Env: cloneEnv(plan.env)}}, nil
	}
	if scope == "" {
		spec, err := m.materializeStable(cfg, plan)
		return Materialization{Spec: spec}, err
	}

	scopeDir := filepath.Join(m.root, "ephemeral", scope)
	home := filepath.Join(scopeDir, "home")
	if !containedUnder(m.root, scopeDir) || !containedUnder(scopeDir, home) {
		return Materialization{}, &MaterializeError{Path: scopeDir, Err: ErrUnsafePath}
	}
	if err := ensureDirectory(scopeDir); err != nil {
		return Materialization{}, &MaterializeError{Path: scopeDir, Err: err}
	}
	if err := ensureDirectory(home); err != nil {
		return Materialization{}, &MaterializeError{Path: home, Err: err}
	}
	spec, err := m.materializeAt(cfg, plan, home, scope)
	if err != nil {
		_ = os.RemoveAll(scopeDir)
		return Materialization{}, err
	}
	var once sync.Once
	closeFn := func() error {
		var cleanupErr error
		once.Do(func() { cleanupErr = m.removeScoped(scope, cfg.ID) })
		return cleanupErr
	}
	return Materialization{Spec: spec, Close: closeFn}, nil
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

func (m *Materializer) materializeStable(cfg Config, plan *Plan) (LaunchSpec, error) {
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
	return m.materializeAt(cfg, plan, home, "")
}

func (m *Materializer) materializeAt(cfg Config, plan *Plan, home, scope string) (LaunchSpec, error) {
	if !containedUnder(m.root, home) {
		return LaunchSpec{}, &MaterializeError{Path: home, Err: ErrUnsafePath}
	}
	if err := ensureDirectory(home); err != nil {
		return LaunchSpec{}, &MaterializeError{Path: home, Err: err}
	}

	if seed := plan.home.seed; seed != nil && !m.noSeed {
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

	if err := writeMarkerScope(home, cfg.ID, scope); err != nil {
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
		if !m.noSeed {
			if seed := plan.home.seed; seed != nil && seed.merge != nil && seed.merge.target == file.relativePath {
				if source, ok := resolveSeedSource(seed.merge.source, m.homeDir, m.env); ok && !sourceInsideHome(source, home) {
					if seedData, ok := readSeedFile(source); ok {
						if merged, ok := mergeModelsJSON(seedData, seed.merge.generated); ok {
							contents = merged
						}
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

func (m *Materializer) removeScoped(scope, providerID string) error {
	if !scopePattern.MatchString(scope) {
		return ErrUnsafePath
	}
	scopeDir := filepath.Join(m.root, "ephemeral", scope)
	if !containedUnder(m.root, scopeDir) {
		return ErrUnsafePath
	}
	info, err := os.Lstat(scopeDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return &MaterializeError{Path: scopeDir, Err: err}
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return &MaterializeError{Path: scopeDir, Err: ErrUnsafePath}
	}
	home := filepath.Join(scopeDir, "home")
	marker, ok := readMarkerDocument(home)
	if !ok || marker.ProviderID != providerID || marker.Scope != scope {
		return nil
	}
	if err := os.RemoveAll(scopeDir); err != nil {
		return &MaterializeError{Path: scopeDir, Err: err}
	}
	_ = os.Remove(filepath.Join(m.root, "ephemeral"))
	return nil
}

// Sweep removes marker-owned ephemeral homes and legacy key-bearing stable
// homes left by a previous process. It never touches stable harness session
// directories outside the provider root.
func (m *Materializer) Sweep(ctx context.Context) error {
	if ctx == nil {
		return ErrNilContext
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	ephemeralRoot := filepath.Join(m.root, "ephemeral")
	if entries, err := os.ReadDir(ephemeralRoot); err == nil {
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return err
			}
			if !entry.IsDir() {
				continue
			}
			scopeDir := filepath.Join(ephemeralRoot, entry.Name())
			marker, ok := readMarkerDocument(filepath.Join(scopeDir, "home"))
			if !ok || marker.Scope != entry.Name() {
				continue
			}
			if err := os.RemoveAll(scopeDir); err != nil {
				return &MaterializeError{Path: scopeDir, Err: err}
			}
		}
		_ = os.Remove(ephemeralRoot)
	}

	entries, err := os.ReadDir(m.root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "prv_") {
			continue
		}
		providerDir := filepath.Join(m.root, entry.Name())
		marker, ok := readMarkerDocument(filepath.Join(providerDir, "home"))
		if !ok || marker.ProviderID != entry.Name() {
			continue
		}
		if err := os.RemoveAll(providerDir); err != nil {
			return &MaterializeError{Path: providerDir, Err: err}
		}
	}
	return nil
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
