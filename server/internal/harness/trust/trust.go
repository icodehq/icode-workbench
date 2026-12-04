// Package trust seeds the folder-trust records that Claude Code and Codex ask
// for the first time a checkout is opened.
//
// It writes only the record a person would create by accepting the harness's
// own dialog. It does not answer tool-permission prompts and it does not
// disable a harness's security checks; unattended launch flags live in the
// session package instead.
//
// This mirrors the desktop service in src/main/harness/trust/workspace-trust.ts:
// Claude gets projects[<worktree>].hasTrustDialogAccepted, Codex gets
// [projects.'<worktree>'] trust_level = "trusted". Other harnesses are a no-op.
package trust

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

const maxConfigBytes = 10 << 20

// Request names the harness and checkout that need a trust record.
type Request struct {
	Harness      string
	WorktreePath string
}

// Options configures the seeder. Env is the environment the harness inherits;
// HomeDir is the host user's home.
type Options struct {
	HomeDir string
	Env     []string
}

// Service serializes per-config read-modify-write operations. The host and the
// harness itself may still race across processes; atomic replacement prevents
// torn files but not lost updates.
type Service struct {
	home  string
	env   []string
	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

// New constructs a trust seeder without touching the filesystem.
func New(opts Options) *Service {
	return &Service{
		home:  opts.HomeDir,
		env:   append([]string(nil), opts.Env...),
		locks: make(map[string]*sync.Mutex),
	}
}

// Prepare writes the harness's trust record. Claude and Codex are the only
// verified adapters; every other harness is a no-op success.
func (s *Service) Prepare(ctx context.Context, req Request) error {
	if ctx == nil {
		return errors.New("trust: nil context")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(req.WorktreePath) == "" {
		return errors.New("trust: worktree path is required")
	}
	switch req.Harness {
	case "claude":
		path, err := s.claudePath()
		if err != nil {
			return err
		}
		return s.withLock(path, func() error { return prepareClaude(path, claudeProjectKey(req.WorktreePath)) })
	case "codex":
		path, err := s.codexPath()
		if err != nil {
			return err
		}
		return s.withLock(path, func() error { return prepareCodex(path, codexProjectKey(req.WorktreePath)) })
	default:
		return nil
	}
}

func (s *Service) withLock(path string, work func() error) error {
	s.mu.Lock()
	lock := s.locks[path]
	if lock == nil {
		lock = &sync.Mutex{}
		s.locks[path] = lock
	}
	s.mu.Unlock()
	lock.Lock()
	defer lock.Unlock()
	return work()
}

func (s *Service) claudePath() (string, error) {
	if configured, ok := execx.LookupEnv(s.env, "CLAUDE_CONFIG_DIR"); ok &&
		filepath.IsAbs(configured) {
		return filepath.Join(configured, ".claude.json"), nil
	}
	if s.home == "" {
		return "", errors.New("trust: home directory is unavailable")
	}
	return filepath.Join(s.home, ".claude.json"), nil
}

func (s *Service) codexPath() (string, error) {
	if configured, ok := execx.LookupEnv(s.env, "CODEX_HOME"); ok &&
		filepath.IsAbs(configured) {
		return filepath.Join(configured, "config.toml"), nil
	}
	if s.home == "" {
		return "", errors.New("trust: home directory is unavailable")
	}
	return filepath.Join(s.home, ".codex", "config.toml"), nil
}

func claudeProjectKey(worktreePath string) string {
	if runtime.GOOS == "windows" {
		// Claude looks up forward-slash spellings on Windows.
		return filepath.ToSlash(worktreePath)
	}
	return worktreePath
}

func codexProjectKey(worktreePath string) string {
	if runtime.GOOS == "windows" {
		// Codex looks up the ordinary backslash spelling; the extended \\?\
		// form does not match its trust lookup.
		return filepath.FromSlash(worktreePath)
	}
	return worktreePath
}

func readConfig(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("trust: config is not a regular file: %s", path)
	}
	if info.Size() > maxConfigBytes {
		return nil, fmt.Errorf("trust: config is too large: %s", path)
	}
	return os.ReadFile(path)
}

func prepareClaude(path, project string) error {
	raw, err := readConfig(path)
	if err != nil {
		return err
	}
	root := map[string]any{}
	if len(strings.TrimSpace(string(raw))) > 0 {
		if err := json.Unmarshal(raw, &root); err != nil {
			return fmt.Errorf("trust: Claude config is not a JSON object: %w", err)
		}
		if root == nil {
			root = map[string]any{}
		}
	}
	projects, ok := root["projects"].(map[string]any)
	if root["projects"] == nil {
		projects = map[string]any{}
		root["projects"] = projects
	} else if !ok {
		return errors.New("trust: Claude projects config is not an object")
	}
	entry, ok := projects[project].(map[string]any)
	if projects[project] == nil {
		entry = map[string]any{}
		projects[project] = entry
	} else if !ok {
		return errors.New("trust: Claude project entry is not an object")
	}
	if accepted, ok := entry["hasTrustDialogAccepted"].(bool); ok && accepted {
		return nil
	}
	entry["hasTrustDialogAccepted"] = true
	var data strings.Builder
	encoder := json.NewEncoder(&data)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(root); err != nil {
		return err
	}
	return writeFileAtomic(path, []byte(data.String()), 0o600)
}

func prepareCodex(path, project string) error {
	raw, err := readConfig(path)
	if err != nil {
		return err
	}
	lines, newline := splitToml(string(raw))
	lines, changed := ensureTrustInToml(lines, project)
	if !changed {
		return nil
	}
	return writeFileAtomic(path, []byte(strings.Join(lines, newline)+newline), 0o600)
}

func splitToml(text string) ([]string, string) {
	newline := "\n"
	if strings.Contains(text, "\r\n") {
		newline = "\r\n"
		text = strings.ReplaceAll(text, "\r\n", "\n")
	}
	if text == "" {
		return nil, newline
	}
	// Drop exactly one trailing newline; the writer always adds one back. This
	// preserves blank lines at the end without accumulating them on each write.
	text = strings.TrimSuffix(text, "\n")
	return strings.Split(text, "\n"), newline
}

func ensureTrustInToml(lines []string, project string) ([]string, bool) {
	header := -1
	for index, line := range lines {
		if path, ok := projectHeaderPath(line); ok && path == project {
			header = index
			break
		}
	}
	if header == -1 {
		if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) != "" {
			lines = append(lines, "")
		}
		lines = append(lines, "[projects."+tomlKey(project)+"]", `trust_level = "trusted"`)
		return lines, true
	}
	end := len(lines)
	for index := header + 1; index < len(lines); index++ {
		if isTableHeader(lines[index]) {
			end = index
			break
		}
	}
	for index := header + 1; index < end; index++ {
		match := trustLevelLine.FindStringSubmatch(lines[index])
		if match == nil {
			continue
		}
		next := match[1] + `"trusted"` + match[2]
		if lines[index] == next {
			return lines, false
		}
		lines[index] = next
		return lines, true
	}
	lines = append(lines, "")
	copy(lines[header+2:], lines[header+1:])
	lines[header+1] = `trust_level = "trusted"`
	return lines, true
}

func projectHeaderPath(line string) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "[projects.") {
		return "", false
	}
	close := strings.Index(trimmed, "]")
	if close < 0 {
		return "", false
	}
	rest := strings.TrimSpace(trimmed[close+1:])
	if rest != "" && !strings.HasPrefix(rest, "#") {
		return "", false
	}
	key := trimmed[len("[projects."):close]
	if len(key) >= 2 && key[0] == '\'' && key[len(key)-1] == '\'' {
		return key[1 : len(key)-1], true
	}
	if len(key) >= 2 && key[0] == '"' && key[len(key)-1] == '"' {
		return unescapeBasicToml(key[1 : len(key)-1]), true
	}
	return "", false
}

func unescapeBasicToml(value string) string {
	var b strings.Builder
	b.Grow(len(value))
	escaped := false
	for _, char := range value {
		if escaped {
			if char == '"' || char == '\\' {
				b.WriteRune(char)
			} else {
				b.WriteRune('\\')
				b.WriteRune(char)
			}
			escaped = false
			continue
		}
		if char == '\\' {
			escaped = true
			continue
		}
		b.WriteRune(char)
	}
	if escaped {
		b.WriteRune('\\')
	}
	return b.String()
}

func isTableHeader(line string) bool {
	return strings.HasPrefix(strings.TrimSpace(line), "[")
}

var trustLevelLine = regexp.MustCompile(`^(\s*trust_level\s*=\s*)(?:"[^"]*"|'[^']*')(.*)$`)

func tomlKey(value string) string {
	if !strings.Contains(value, "'") {
		return "'" + value + "'"
	}
	return `"` + strings.ReplaceAll(strings.ReplaceAll(value, `\`, `\\`), `"`, `\"`) + `"`
}

func writeFileAtomic(path string, data []byte, mode fs.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".icode-trust-*")
	if err != nil {
		return err
	}
	temporary := file.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(temporary)
		}
	}()
	if err := file.Chmod(mode); err != nil {
		_ = file.Close()
		return err
	}
	if _, err := file.Write(data); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := replaceFile(temporary, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func replaceFile(temporary, destination string) error {
	var err error
	attempts := 1
	if runtime.GOOS == "windows" {
		attempts = 4
	}
	for attempt := 0; attempt < attempts; attempt++ {
		err = os.Rename(temporary, destination)
		if err == nil {
			return nil
		}
		if attempt+1 < attempts {
			time.Sleep(time.Duration(10*(attempt+1)) * time.Millisecond)
		}
	}
	return err
}
