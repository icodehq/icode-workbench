package workspace

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

const (
	sshTimeout       = 25 * time.Second
	sshScanTimeout   = 15 * time.Second
	sshKeygenTimeout = 15 * time.Second
)

// SSHKeyInfo is one repo-scoped public key.
type SSHKeyInfo struct {
	Path        string
	Type        string
	Fingerprint string
	PublicKey   string
}

// SSHStatus describes the repo-scoped SSH setup and available tools.
type SSHStatus struct {
	SSHAvailable     bool
	KeygenAvailable  bool
	KeyscanAvailable bool
	AgentAvailable   bool
	AgentIdentities  *int
	Home             string
	KeyPath          string
	KnownHostsPath   string
	KeyExists        bool
	Keys             []SSHKeyInfo
	SSHPath          string
	KeygenPath       string
	KeyscanPath      string
}

// SSHGenerateResult is a newly generated repo-scoped key.
type SSHGenerateResult struct {
	Status    string
	KeyPath   string
	PublicKey string
}

// SSHFingerprint is one host-key candidate.
type SSHFingerprint struct {
	Type        string
	Fingerprint string
}

// SSHTestResult is the outcome of a clone-host test.
type SSHTestResult struct {
	Status       string
	Host         string
	Port         int
	Fingerprints []SSHFingerprint
	Reason       string
	Detail       string
}

// SSHTrustResult reports that the requested host key was written.
type SSHTrustResult struct {
	Status string
}

type sshScope struct {
	kind     string
	dir      string
	repoRoot string
}

func (s *Service) sshScope(repoID, attemptID string) (sshScope, error) {
	if (repoID == "") == (attemptID == "") {
		return sshScope{}, fmt.Errorf("%w: exactly one of repoId or attemptId is required", ErrInvalidRequest)
	}
	if repoID != "" {
		repo, err := s.GetRepository(context.Background(), repoID)
		if err != nil {
			return sshScope{}, err
		}
		engineRepo, err := s.git.OpenRepository(context.Background(), repo.Path)
		if err != nil {
			return sshScope{}, mapRepoOpenError(err)
		}
		return sshScope{
			kind:     "repo",
			dir:      filepath.Join(engineRepo.CommonDir(), "icode", "ssh"),
			repoRoot: repo.Path,
		}, nil
	}
	if !validAttemptID(attemptID) {
		return sshScope{}, fmt.Errorf("%w: invalid SSH attempt ID", ErrInvalidRequest)
	}
	return sshScope{
		kind: "temporary",
		dir:  filepath.Join(s.opts.DataDir, "clone-auth", "ssh-"+attemptID),
	}, nil
}

func validAttemptID(value string) bool {
	if len(value) == 0 || len(value) > 128 {
		return false
	}
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
			r == '.' || r == '_' || r == ':' || r == '-' {
			continue
		}
		return false
	}
	return true
}

// SSHStatus reports tool availability and the scope's key.
func (s *Service) SSHStatus(ctx context.Context, repoID, attemptID string) (SSHStatus, error) {
	scope, err := s.sshScope(repoID, attemptID)
	if err != nil {
		return SSHStatus{}, err
	}
	sshPath, _ := exec.LookPath("ssh")
	keygenPath, _ := exec.LookPath("ssh-keygen")
	keyscanPath, _ := exec.LookPath("ssh-keyscan")
	home, _ := os.UserHomeDir()
	status := SSHStatus{
		SSHAvailable: sshPath != "", KeygenAvailable: keygenPath != "",
		KeyscanAvailable: keyscanPath != "", Home: home,
		KeyPath:        filepath.Join(scope.dir, "id_ed25519"),
		KnownHostsPath: filepath.Join(scope.dir, "known_hosts"),
		SSHPath:        sshPath, KeygenPath: keygenPath, KeyscanPath: keyscanPath,
	}
	if info, err := os.Stat(status.KeyPath); err == nil && info.Mode().IsRegular() {
		status.KeyExists = true
		publicKey, _ := os.ReadFile(status.KeyPath + ".pub")
		status.Keys = append(status.Keys, SSHKeyInfo{
			Path: status.KeyPath, Type: publicKeyType(string(publicKey)),
			Fingerprint: fingerprintOf(ctx, s, status.KeyPath+".pub"),
			PublicKey:   strings.TrimSpace(string(publicKey)),
		})
	}
	if sshPath != "" {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		res, err := s.run(ctx, s.opts.DataDir, nil, "ssh-add", "-l")
		cancel()
		if err == nil && (res.ExitCode == 0 || res.ExitCode == 1) {
			status.AgentAvailable = true
		}
	}
	return status, nil
}

// SSHGenerate creates a repo-scoped ed25519 key. Consent is required.
func (s *Service) SSHGenerate(ctx context.Context, repoID, attemptID string, consent bool) (SSHGenerateResult, error) {
	if !consent {
		return SSHGenerateResult{}, fmt.Errorf("%w: key generation requires consent", ErrInvalidRequest)
	}
	scope, err := s.sshScope(repoID, attemptID)
	if err != nil {
		return SSHGenerateResult{}, err
	}
	if _, err := exec.LookPath("ssh-keygen"); err != nil {
		return SSHGenerateResult{}, ErrSSHUnavailable
	}
	if err := ensureDir(scope.dir); err != nil {
		return SSHGenerateResult{}, err
	}
	keyPath := filepath.Join(scope.dir, "id_ed25519")
	if _, err := os.Stat(keyPath); err == nil {
		publicKey, readErr := os.ReadFile(keyPath + ".pub")
		if readErr != nil {
			return SSHGenerateResult{}, readErr
		}
		return SSHGenerateResult{
			Status: "exists", KeyPath: keyPath, PublicKey: strings.TrimSpace(string(publicKey)),
		}, nil
	}
	res, err := s.run(ctx, s.opts.DataDir, nil,
		"ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "iCode clone", "-f", keyPath)
	if err != nil || res.ExitCode != 0 {
		return SSHGenerateResult{}, fmt.Errorf("%w: ssh-keygen failed", ErrSSHUnavailable)
	}
	_ = os.Chmod(keyPath, 0o600)
	publicKey, err := os.ReadFile(keyPath + ".pub")
	if err != nil {
		return SSHGenerateResult{}, err
	}
	if scope.kind == "repo" {
		_ = s.installSSHCommand(ctx, scope)
	}
	return SSHGenerateResult{
		Status: "created", KeyPath: keyPath, PublicKey: strings.TrimSpace(string(publicKey)),
	}, nil
}

// SSHTest checks whether the scope can reach the URL's SSH host.
func (s *Service) SSHTest(ctx context.Context, repoID, attemptID, rawURL string) (SSHTestResult, error) {
	scope, err := s.sshScope(repoID, attemptID)
	if err != nil {
		return SSHTestResult{}, err
	}
	host, port, err := parseSSHHost(rawURL)
	if err != nil {
		return SSHTestResult{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
	}
	if _, err := exec.LookPath("ssh"); err != nil {
		return SSHTestResult{Status: "ssh_unavailable"}, nil
	}
	if err := ensureDir(scope.dir); err != nil {
		return SSHTestResult{}, err
	}
	if err := ensureKnownHosts(scope.dir); err != nil {
		return SSHTestResult{}, err
	}
	command, err := s.sshCommand(scope.dir)
	if err != nil {
		return SSHTestResult{}, err
	}
	res, err := s.run(ctx, s.opts.DataDir, map[string]string{
		"GIT_SSH_COMMAND": command,
		"GIT_ASKPASS":     "",
		"SSH_ASKPASS":     "",
	}, "git", "ls-remote", "--", rawURL, "HEAD")
	if err != nil {
		return SSHTestResult{Status: "network", Host: host, Port: port, Detail: err.Error()}, nil
	}
	if res.ExitCode == 0 {
		return SSHTestResult{Status: "ok", Host: host, Port: port}, nil
	}
	stderr := strings.ToLower(res.StderrTail)
	result := SSHTestResult{Host: host, Port: port, Detail: truncateDetail(res.StderrTail, 500)}
	switch {
	case strings.Contains(stderr, "host key verification failed") ||
		strings.Contains(stderr, "no ed25519 host key") ||
		strings.Contains(stderr, "no rsa host key") ||
		strings.Contains(stderr, "no ecdsa host key"):
		result.Status = "host_key_unknown"
		result.Host, result.Port = sshHostKeyTarget(res.StderrTail, host, port)
		result.Fingerprints = s.scanFingerprints(ctx, result.Host, result.Port)
	case strings.Contains(stderr, "permission denied"):
		result.Status = "auth_failed"
		switch {
		case strings.Contains(stderr, "publickey"):
			result.Reason = "publickey"
		case strings.Contains(stderr, "agent"):
			result.Reason = "agent"
		default:
			result.Reason = "other"
		}
	default:
		result.Status = "network"
	}
	return result, nil
}

// SSHTrust appends the scanned host key lines matching fingerprints.
func (s *Service) SSHTrust(
	ctx context.Context,
	repoID, attemptID, host string,
	port int,
	fingerprints []string,
) (SSHTrustResult, error) {
	scope, err := s.sshScope(repoID, attemptID)
	if err != nil {
		return SSHTrustResult{}, err
	}
	if host == "" || port <= 0 || port > 65535 || len(fingerprints) == 0 {
		return SSHTrustResult{}, fmt.Errorf("%w: host, port, and fingerprints are required", ErrInvalidRequest)
	}
	if err := ensureDir(scope.dir); err != nil {
		return SSHTrustResult{}, err
	}
	if err := ensureKnownHosts(scope.dir); err != nil {
		return SSHTrustResult{}, err
	}
	lines, scanErr := s.scan(ctx, host, port)
	if scanErr != nil {
		return SSHTrustResult{}, scanErr
	}
	wanted := make(map[string]bool, len(fingerprints))
	for _, value := range fingerprints {
		wanted[value] = true
	}
	knownPath := filepath.Join(scope.dir, "known_hosts")
	existing, _ := os.ReadFile(knownPath)
	existingText := string(existing)
	var additions []string
	matched := 0
	for _, line := range lines {
		fp := fingerprintLine(ctx, s, line)
		if !wanted[fp] {
			continue
		}
		matched++
		if !strings.Contains(existingText, line) {
			additions = append(additions, line)
		}
	}
	if matched == 0 {
		return SSHTrustResult{}, ErrSSHTrustFailed
	}
	if len(additions) == 0 {
		return SSHTrustResult{Status: "already-trusted"}, nil
	}
	file, err := os.OpenFile(knownPath, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return SSHTrustResult{}, err
	}
	defer file.Close()
	for _, line := range additions {
		if _, err := file.WriteString(line + "\n"); err != nil {
			return SSHTrustResult{}, err
		}
	}
	if scope.kind == "repo" {
		_ = s.installSSHCommand(ctx, scope)
	}
	return SSHTrustResult{Status: "trusted"}, nil
}

func (s *Service) sshCloneOptions(attemptID string) (gitx.NetworkOptions, error) {
	if !validAttemptID(attemptID) {
		return gitx.NetworkOptions{}, fmt.Errorf("%w: invalid SSH attempt ID", ErrInvalidRequest)
	}
	dir := filepath.Join(s.opts.DataDir, "clone-auth", "ssh-"+attemptID)
	if err := ensureDir(dir); err != nil {
		return gitx.NetworkOptions{}, err
	}
	if err := ensureKnownHosts(dir); err != nil {
		return gitx.NetworkOptions{}, err
	}
	command, err := s.sshCommand(dir)
	if err != nil {
		return gitx.NetworkOptions{}, err
	}
	return gitx.NetworkOptions{Env: map[string]string{
		"GIT_SSH_COMMAND": command,
		"GIT_ASKPASS":     "",
		"SSH_ASKPASS":     "",
	}}, nil
}

func (s *Service) relocateSSH(attemptID, commonDir, repoRoot string) error {
	if !validAttemptID(attemptID) {
		return fmt.Errorf("%w: invalid SSH attempt ID", ErrInvalidRequest)
	}
	source := filepath.Join(s.opts.DataDir, "clone-auth", "ssh-"+attemptID)
	target := filepath.Join(commonDir, "icode", "ssh")
	if _, err := os.Stat(source); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err := ensureDir(filepath.Join(commonDir, "icode")); err != nil {
		return err
	}
	if err := ensureDir(target); err != nil {
		return err
	}
	for _, name := range []string{"id_ed25519", "id_ed25519.pub"} {
		data, err := os.ReadFile(filepath.Join(source, name))
		if err != nil {
			continue
		}
		mode := os.FileMode(0o600)
		if strings.HasSuffix(name, ".pub") {
			mode = 0o644
		}
		if err := os.WriteFile(filepath.Join(target, name), data, mode); err != nil {
			return err
		}
	}
	if known, err := os.ReadFile(filepath.Join(source, "known_hosts")); err == nil {
		file, err := os.OpenFile(filepath.Join(target, "known_hosts"),
			os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
		if err != nil {
			return err
		}
		_, writeErr := file.Write(known)
		_ = file.Close()
		if writeErr != nil {
			return writeErr
		}
	}
	_ = os.RemoveAll(source)
	scope := sshScope{kind: "repo", dir: target, repoRoot: repoRoot}
	return s.installSSHCommand(context.Background(), scope)
}

func (s *Service) installSSHCommand(ctx context.Context, scope sshScope) error {
	if scope.repoRoot == "" || scope.kind != "repo" {
		return nil
	}
	command, err := s.sshCommand(scope.dir)
	if err != nil {
		return err
	}
	return s.git.ConfigSetLocal(ctx, scope.repoRoot, "core.sshCommand", command)
}

func (s *Service) sshCommand(dir string) (string, error) {
	knownHosts := filepath.Join(dir, "known_hosts")
	if _, err := os.Stat(knownHosts); err != nil {
		return "", err
	}
	parts := []string{
		"ssh",
		"-o", "BatchMode=yes",
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ConnectTimeout=10",
		"-o", shellQuoteValue("UserKnownHostsFile=" + knownHosts),
	}
	key := filepath.Join(dir, "id_ed25519")
	if _, err := os.Stat(key); err == nil {
		parts = append(parts, "-o", "IdentitiesOnly=yes", "-i", shellQuoteValue(key))
	}
	return strings.Join(parts, " "), nil
}

func (s *Service) scan(ctx context.Context, host string, port int) ([]string, error) {
	if _, err := exec.LookPath("ssh-keyscan"); err != nil {
		return nil, ErrSSHUnavailable
	}
	res, err := s.run(ctx, s.opts.DataDir, nil,
		"ssh-keyscan", "-T", "5", "-p", strconv.Itoa(port), "-t", "rsa,ecdsa,ed25519", host)
	if err != nil || res.ExitCode != 0 {
		return nil, fmt.Errorf("%w: ssh-keyscan failed", ErrSSHHostKeyUnknown)
	}
	var lines []string
	for _, line := range strings.Split(res.Stdout, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return nil, fmt.Errorf("%w: no host keys were found", ErrSSHHostKeyUnknown)
	}
	return lines, nil
}

var hostKeyTargetPattern = regexp.MustCompile(`for \[([^\]]+)\]:([0-9]+)`)

// sshHostKeyTarget follows an ssh_config HostName/Port rewrite reported by
// OpenSSH, so scanning and trust use the host the connection actually reached.
func sshHostKeyTarget(stderr, fallbackHost string, fallbackPort int) (string, int) {
	match := hostKeyTargetPattern.FindStringSubmatch(stderr)
	if len(match) == 3 {
		if port, err := strconv.Atoi(match[2]); err == nil && port > 0 && port <= 65535 {
			return match[1], port
		}
	}
	return fallbackHost, fallbackPort
}

func (s *Service) scanFingerprints(ctx context.Context, host string, port int) []SSHFingerprint {
	lines, err := s.scan(ctx, host, port)
	if err != nil {
		return nil
	}
	out := make([]SSHFingerprint, 0, len(lines))
	for _, line := range lines {
		fp := fingerprintLine(ctx, s, line)
		if fp == "" {
			continue
		}
		out = append(out, SSHFingerprint{Type: keyTypeFromLine(line), Fingerprint: fp})
	}
	return out
}

func fingerprintLine(ctx context.Context, s *Service, line string) string {
	res, err := s.runWithStdin(ctx, s.opts.DataDir, []byte(line+"\n"),
		"ssh-keygen", "-lf", "-")
	if err != nil || res.ExitCode != 0 {
		return ""
	}
	fields := strings.Fields(res.Stdout)
	if len(fields) < 2 {
		return ""
	}
	return fields[1]
}

func fingerprintOf(ctx context.Context, s *Service, path string) string {
	res, err := s.run(ctx, s.opts.DataDir,
		nil, "ssh-keygen", "-lf", path)
	if err != nil || res.ExitCode != 0 {
		return ""
	}
	fields := strings.Fields(res.Stdout)
	if len(fields) < 2 {
		return ""
	}
	return fields[1]
}

func keyTypeFromLine(line string) string {
	fields := strings.Fields(line)
	if len(fields) >= 2 {
		return fields[1]
	}
	return ""
}

func publicKeyType(publicKey string) string {
	fields := strings.Fields(publicKey)
	if len(fields) > 0 {
		return fields[0]
	}
	return ""
}

func parseSSHHost(raw string) (string, int, error) {
	lower := strings.ToLower(raw)
	if strings.Contains(raw, "://") {
		if !strings.HasPrefix(lower, "ssh://") && !strings.HasPrefix(lower, "git+ssh://") {
			return "", 0, errors.New("not an ssh URL")
		}
		parsed, err := url.Parse(raw)
		if err != nil || parsed.Hostname() == "" {
			return "", 0, errors.New("invalid ssh URL")
		}
		port := 22
		if value := parsed.Port(); value != "" {
			parsedPort, err := strconv.Atoi(value)
			if err != nil || parsedPort <= 0 || parsedPort > 65535 {
				return "", 0, errors.New("invalid ssh port")
			}
			port = parsedPort
		}
		return parsed.Hostname(), port, nil
	}
	colon := strings.Index(raw, ":")
	at := strings.LastIndex(raw[:maxInt(colon, 0)], "@")
	if colon <= 0 {
		return "", 0, errors.New("invalid scp-like ssh URL")
	}
	hostPart := raw[:colon]
	if at >= 0 {
		hostPart = raw[at+1 : colon]
	}
	if hostPart == "" || strings.Contains(hostPart, "/") {
		return "", 0, errors.New("invalid ssh host")
	}
	if host, portText, err := net.SplitHostPort(hostPart); err == nil {
		port, convErr := strconv.Atoi(portText)
		if convErr != nil || port <= 0 || port > 65535 {
			return "", 0, errors.New("invalid ssh port")
		}
		return host, port, nil
	}
	return hostPart, 22, nil
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func (s *Service) run(
	ctx context.Context,
	dir string,
	env map[string]string,
	argv ...string,
) (execx.Result, error) {
	return s.runner.Run(ctx, execx.Request{
		Dir: dir, Argv: argv, Env: env, Timeout: sshTimeout,
	})
}

func (s *Service) runWithStdin(
	ctx context.Context,
	dir string,
	stdin []byte,
	argv ...string,
) (execx.Result, error) {
	return s.runner.Run(ctx, execx.Request{
		Dir: dir, Argv: argv, Stdin: stdin, Timeout: sshKeygenTimeout,
	})
}

func ensureDir(dir string) error {
	if info, err := os.Lstat(dir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return fmt.Errorf("workspace: %s is not a directory", dir)
		}
		return os.Chmod(dir, 0o700)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.MkdirAll(dir, 0o700)
}

func ensureKnownHosts(dir string) error {
	path := filepath.Join(dir, "known_hosts")
	if _, err := os.Stat(path); err == nil {
		return nil
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return nil
		}
		return err
	}
	return file.Close()
}

func shellQuoteValue(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}
