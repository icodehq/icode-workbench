package fsx

import (
	"os"
	"strings"
	"sync"
)

// ignoreMatcher is shared by List filtering, Ignored, and the watch pump.
// Sources are cached; watch events and UpdateIgnore invalidate them.
type ignoreMatcher struct {
	root *os.Root

	mu      sync.Mutex
	cfg     IgnoreConfig
	user    []*gitPattern
	extra   []*gitPattern
	skip    map[string]bool
	sources map[string]*ignoreSource
}

type ignoreSource struct {
	patterns []*gitPattern
}

func newIgnoreMatcher(root *os.Root, cfg IgnoreConfig) *ignoreMatcher {
	m := &ignoreMatcher{root: root, sources: make(map[string]*ignoreSource)}
	m.setConfig(cfg)
	return m
}

func (m *ignoreMatcher) setConfig(cfg IgnoreConfig) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cfg = cfg
	m.user = parseGitignoreCase([]byte(strings.Join(cfg.UserPatterns, "\n")), cfg.CaseInsensitive)
	m.extra = parseGitignoreCase([]byte(strings.Join(cfg.ExtraPatterns, "\n")), cfg.CaseInsensitive)
	m.skip = make(map[string]bool, len(cfg.SkipDirs)+1)
	m.skip[".git"] = true
	for _, dir := range cfg.SkipDirs {
		if dir != "" {
			m.skip[dir] = true
		}
	}
	m.sources = make(map[string]*ignoreSource)
}

func (m *ignoreMatcher) update(cfg IgnoreConfig) {
	m.setConfig(cfg)
}

// Ignored reports whether a workspace-relative path is hidden by `.git`, user
// patterns, or (when enabled) the .gitignore chain.
func (m *ignoreMatcher) Ignored(rel string, isDir bool) bool {
	if rel == "" {
		return false
	}
	if hasGitSegment(rel) {
		return true
	}
	m.mu.Lock()
	user := m.user
	respect := m.cfg.RespectGitignore
	m.mu.Unlock()
	if matchPatternsWithParents(user, rel, isDir) {
		return true
	}
	if !respect {
		return false
	}
	for _, ancestor := range ancestors(rel) {
		if m.gitIgnored(ancestor, true) {
			return true
		}
	}
	return m.gitIgnored(rel, isDir)
}

func (m *ignoreMatcher) gitIgnored(rel string, isDir bool) bool {
	m.mu.Lock()
	extra := m.extra
	m.mu.Unlock()

	ignored := false
	if matched, value := matchPatterns(extra, rel, "", isDir); matched {
		ignored = value
	}
	for _, dir := range sourceDirs(rel) {
		patterns := m.source(dir)
		if matched, value := matchPatterns(patterns, rel, dir, isDir); matched {
			ignored = value
		}
	}
	return ignored
}

func (m *ignoreMatcher) source(dir string) []*gitPattern {
	m.mu.Lock()
	if source, ok := m.sources[dir]; ok {
		m.mu.Unlock()
		return source.patterns
	}
	m.mu.Unlock()

	patterns := m.loadSource(dir)

	m.mu.Lock()
	if existing, ok := m.sources[dir]; ok {
		m.mu.Unlock()
		return existing.patterns
	}
	if m.cfg.CacheEntries > 0 && len(m.sources) >= m.cfg.CacheEntries {
		m.sources = make(map[string]*ignoreSource)
	}
	m.sources[dir] = &ignoreSource{patterns: patterns}
	m.mu.Unlock()
	return patterns
}

func (m *ignoreMatcher) loadSource(dir string) []*gitPattern {
	rel := joinRel(dir, ".gitignore")
	data, err := m.root.ReadFile(rootName(rel))
	if err != nil {
		return nil
	}
	m.mu.Lock()
	caseInsensitive := m.cfg.CaseInsensitive
	m.mu.Unlock()
	return parseGitignoreCase(data, caseInsensitive)
}

func (m *ignoreMatcher) invalidate(rel string) {
	if baseRel(rel) != ".gitignore" {
		return
	}
	dir := parentRel(rel)
	m.mu.Lock()
	delete(m.sources, dir)
	m.mu.Unlock()
}

func (m *ignoreMatcher) resetSources() {
	m.mu.Lock()
	m.sources = make(map[string]*ignoreSource)
	m.mu.Unlock()
}

func (m *ignoreMatcher) prefetch(rel string) {
	for _, dir := range sourceDirs(joinRel(rel, "x")) {
		m.source(dir)
	}
}

// watchSkip applies the watch-only structural rules (SkipDirs, swap/temp files,
// writer staging files). It is cheap and never reads .gitignore.
func (m *ignoreMatcher) watchSkip(rel string) bool {
	if rel == "" {
		return false
	}
	m.mu.Lock()
	skip := m.skip
	m.mu.Unlock()
	for _, segment := range strings.Split(rel, "/") {
		if skip[segment] || strings.Contains(segment, ".icode-write-") {
			return true
		}
	}
	name := baseRel(rel)
	return strings.HasSuffix(name, ".swp") || strings.HasSuffix(name, ".tmp")
}

// matchPatterns returns the last matching pattern's value. sourceDir is the
// directory containing the patterns.
func matchPatterns(patterns []*gitPattern, target, sourceDir string, isDir bool) (bool, bool) {
	matched := false
	value := false
	for _, pattern := range patterns {
		if pattern.matches(target, sourceDir, isDir) {
			matched = true
			value = !pattern.negated
		}
	}
	return matched, value
}

// matchPatternsWithParents applies the parent-directory rule to a pattern set
// anchored at the workspace root.
func matchPatternsWithParents(patterns []*gitPattern, target string, isDir bool) bool {
	for _, ancestor := range ancestors(target) {
		if matched, value := matchPatterns(patterns, ancestor, "", true); matched && value {
			return true
		}
	}
	if matched, value := matchPatterns(patterns, target, "", isDir); matched && value {
		return true
	}
	return false
}

// ancestors returns the proper ancestor directories of rel, nearest last.
func ancestors(rel string) []string {
	if rel == "" {
		return nil
	}
	var out []string
	for i := 0; i < len(rel); i++ {
		if rel[i] == '/' {
			out = append(out, rel[:i])
		}
	}
	return out
}

// sourceDirs returns the .gitignore source directories that apply to rel:
// root through rel's parent, in precedence order.
func sourceDirs(rel string) []string {
	dirs := []string{""}
	for _, ancestor := range ancestors(rel) {
		dirs = append(dirs, ancestor)
	}
	return dirs
}

// Ignored reports the shared hide policy for a path.
func (w *Workspace) Ignored(path string) bool {
	if w.check() != nil {
		return false
	}
	rel, err := validatePath(path, true, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return false
	}
	isDir := false
	if info, statErr := w.root().Stat(rootName(rel)); statErr == nil {
		isDir = info.IsDir()
	}
	return w.ignore().Ignored(rel, isDir)
}

// UpdateIgnore replaces the ignore configuration and forces every subscription
// on this handle to rescan.
func (w *Workspace) UpdateIgnore(cfg IgnoreConfig) error {
	if err := w.check(); err != nil {
		return err
	}
	normalized, err := normalizeIgnoreConfig(cfg)
	if err != nil {
		return err
	}
	w.ignore().update(normalized)
	w.mu.Lock()
	subs := make([]*Subscription, 0, len(w.subs))
	for sub := range w.subs {
		subs = append(subs, sub)
	}
	w.mu.Unlock()
	for _, sub := range subs {
		sub.requestRescan()
	}
	return nil
}

func (w *Workspace) watchIgnored(rel string, isDir bool) bool {
	if w.ignore().watchSkip(rel) {
		return true
	}
	return w.ignore().Ignored(rel, isDir)
}

func (w *Workspace) pathIsDir(rel string) bool {
	info, err := w.root().Stat(rootName(rel))
	return err == nil && info.IsDir()
}
