// Package cloneauth holds repo-scoped Git credentials.
//
// A transient attempt answers one clone. A repository store keeps a credential
// under <git-common-dir>/icode/credential and wires a URL-scoped helper into the
// repository's local config. Nothing is written to ~/.git-credentials or the
// global Git config.
package cloneauth

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

const (
	attemptTTL   = 12 * time.Hour
	maxSecretLen = 4096
	helperScript = `#!/bin/sh
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 0
protocol=
host=
path=
while IFS= read -r line; do
  case "$line" in
    protocol=*) protocol=${line#protocol=} ;;
    host=*) host=${line#host=} ;;
    path=*) path=${line#path=} ;;
    "") break ;;
  esac
done
[ "$protocol" = "$(cat "$dir/protocol")" ] || exit 0
[ "$host" = "$(cat "$dir/host")" ] || exit 0
expected="$(cat "$dir/path")"
raw="$(cat "$dir/path_raw")"
[ "${path#/}" = "${expected#/}" ] || [ "$path" = "$raw" ] || exit 0
printf 'username=%s\npassword=%s\n' "$(sed -n '1p' "$dir/secret")" "$(sed -n '2p' "$dir/secret")"
`
)

// Credential is one HTTPS username and token.
type Credential struct {
	URL      string
	Username string
	Password []byte
}

type urlInfo struct {
	protocol string
	host     string
	path     string
	rawPath  string
	config   string
}

func parseURL(raw string) (urlInfo, error) {
	parsed, err := url.Parse(raw)
	if err != nil {
		return urlInfo{}, fmt.Errorf("cloneauth: invalid URL: %w", err)
	}
	if parsed.Scheme != "https" {
		return urlInfo{}, fmt.Errorf("cloneauth: only https URLs can use a saved credential")
	}
	if parsed.Host == "" {
		return urlInfo{}, fmt.Errorf("cloneauth: URL has no host")
	}
	if parsed.User != nil {
		return urlInfo{}, fmt.Errorf("cloneauth: put credentials in the auth fields, not the URL")
	}
	if strings.ContainsAny(parsed.Host+parsed.Path+parsed.EscapedPath(), "\r\n\x00") {
		return urlInfo{}, fmt.Errorf("cloneauth: URL contains control characters")
	}
	return urlInfo{
		protocol: parsed.Scheme,
		host:     parsed.Host,
		path:     parsed.Path,
		rawPath:  parsed.EscapedPath(),
		config:   parsed.String(),
	}, nil
}

func validateCredential(cred Credential) (urlInfo, error) {
	info, err := parseURL(cred.URL)
	if err != nil {
		return urlInfo{}, err
	}
	if len(cred.Username) == 0 || len(cred.Username) > 255 || len(cred.Password) == 0 ||
		len(cred.Password) > maxSecretLen {
		return urlInfo{}, fmt.Errorf("cloneauth: invalid credential length")
	}
	if strings.ContainsAny(cred.Username, "\r\n\x00") ||
		strings.ContainsAny(string(cred.Password), "\r\n\x00") {
		return urlInfo{}, fmt.Errorf("cloneauth: credentials must be single lines")
	}
	return info, nil
}

// Attempt is a one-clone credential bundle.
type Attempt struct {
	Dir     string
	options gitx.NetworkOptions
}

// NewAttempt writes a temporary helper and returns the Git options that use it.
func NewAttempt(dataDir string, cred Credential) (*Attempt, error) {
	info, err := validateCredential(cred)
	if err != nil {
		return nil, err
	}
	base := filepath.Join(dataDir, "clone-auth")
	if err := secureMkdirAll(base); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(base, "https-")
	if err != nil {
		return nil, err
	}
	if err := writeBundle(dir, info, cred); err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	helper := filepath.Join(dir, "helper.sh")
	return &Attempt{
		Dir: dir,
		options: gitx.NetworkOptions{
			GitOptions: []string{
				"-c", "credential.helper=",
				"-c", "credential.helper=!sh " + shellQuote(helper),
				"-c", "credential.useHttpPath=true",
			},
			Env: map[string]string{
				"GIT_ASKPASS":         "",
				"SSH_ASKPASS":         "",
				"GIT_TERMINAL_PROMPT": "0",
			},
		},
	}, nil
}

// Options returns the Git configuration that answers with this credential.
func (a *Attempt) Options() gitx.NetworkOptions { return a.options }

// Dispose removes the temporary credential bundle.
func (a *Attempt) Dispose() error {
	if a == nil || a.Dir == "" {
		return nil
	}
	return os.RemoveAll(a.Dir)
}

// Sweep removes stale temporary bundles.
func Sweep(dataDir string) {
	base := filepath.Join(dataDir, "clone-auth")
	entries, err := os.ReadDir(base)
	if err != nil {
		return
	}
	now := time.Now()
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil || now.Sub(info.ModTime()) < attemptTTL {
			continue
		}
		_ = os.RemoveAll(filepath.Join(base, entry.Name()))
	}
}

// SaveCredential stores a credential in a repository's Git common dir and
// installs a URL-scoped helper in its local config.
func SaveCredential(ctx context.Context, engine *gitx.Engine, repoRoot string, cred Credential) error {
	info, err := validateCredential(cred)
	if err != nil {
		return err
	}
	repo, err := engine.OpenRepository(ctx, repoRoot)
	if err != nil {
		return err
	}
	commonDir := repo.CommonDir()
	dir := filepath.Join(commonDir, "icode", "credential")
	if err := secureMkdirAll(filepath.Join(commonDir, "icode")); err != nil {
		return err
	}
	if err := secureMkdirAll(dir); err != nil {
		return err
	}
	if err := writeBundle(dir, info, cred); err != nil {
		return err
	}
	// A repository-local credential.helper is the only form Git applies before
	// an inherited helper: URL-scoped helpers are consulted alongside the
	// global list rather than replacing it. The local config still limits the
	// credential to this repository (and its worktrees).
	const key = "credential.helper"
	if err := engine.ConfigUnsetAllLocal(ctx, repoRoot, key); err != nil {
		return err
	}
	if err := engine.ConfigAddLocal(ctx, repoRoot, key, ""); err != nil {
		return err
	}
	helper := filepath.Join(dir, "helper.sh")
	if err := engine.ConfigAddLocal(ctx, repoRoot, key, "!sh "+shellQuote(helper)); err != nil {
		return err
	}
	if err := engine.ConfigSetLocal(ctx, repoRoot, "credential.useHttpPath", "true"); err != nil {
		return err
	}
	// Bind the helper to this URL so a different remote in the same repository
	// does not receive this token.
	return engine.ConfigSetLocal(ctx, repoRoot, "credential."+info.config+".useHttpPath", "true")
}

// HelperPath is where a repository keeps its helper script.
func HelperPath(commonDir string) string {
	return filepath.Join(commonDir, "icode", "credential", "helper.sh")
}

func writeBundle(dir string, info urlInfo, cred Credential) error {
	if err := os.WriteFile(filepath.Join(dir, "protocol"), []byte(info.protocol), 0o600); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "host"), []byte(info.host), 0o600); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "path"), []byte(info.path), 0o600); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "path_raw"), []byte(info.rawPath), 0o600); err != nil {
		return err
	}
	secret := append([]byte(cred.Username), '\n')
	secret = append(secret, cred.Password...)
	secret = append(secret, '\n')
	if err := os.WriteFile(filepath.Join(dir, "secret"), secret, 0o600); err != nil {
		return err
	}
	helper := filepath.Join(dir, "helper.sh")
	if err := os.WriteFile(helper, []byte(helperScript), 0o700); err != nil {
		return err
	}
	return os.Chmod(helper, 0o700)
}

func secureMkdirAll(dir string) error {
	if info, err := os.Lstat(dir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return fmt.Errorf("cloneauth: %s is not a directory", dir)
		}
		return os.Chmod(dir, 0o700)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.MkdirAll(dir, 0o700)
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}
