//go:build windows

package wslbridge

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/host"
	"github.com/icodehq/icode-workbench/server/internal/legacy"
	"github.com/icodehq/icode-workbench/server/internal/netproxy"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const bridgeHeader = "X-ICode-Bridge-Secret"

const guestBridgeName = "icode-bridge.mjs"

func run(ctx context.Context, args []string, version string) error {
	flags := flag.NewFlagSet("wsl-bridge", flag.ContinueOnError)
	apiURL := flags.String("api", "", "icode-api base URL")
	caFile := flags.String("api-ca", "", "extra CA certificate PEM")
	dataRoot := flags.String("data-root", "", "bridge identity directory")
	guestDir := flags.String("guest-dir", "", "directory containing Linux icodelet binaries")
	distro := flags.String("distro", "", "WSL distribution (empty = default)")
	name := flags.String("name", "", "host display name")
	profileDir := flags.String("profile-dir", "", "Windows iCode profile directory")
	scope := flags.String("scope", "", "legacy profile scope (12 hex characters)")
	legacyDB := flags.String("legacy-db", "", "pre-rewrite icode.sqlite to import")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *apiURL == "" || *dataRoot == "" || *guestDir == "" {
		return errors.New("wslbridge: --api, --data-root, and --guest-dir are required")
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	return runBridge(ctx, Options{
		APIURL: *apiURL, CAFile: *caFile, DataRoot: *dataRoot, GuestDir: *guestDir,
		Distro: *distro, Name: *name, Version: version, Logger: logger,
		ProfileDir: *profileDir, Scope: *scope, LegacyDB: *legacyDB,
	})
}

func runBridge(ctx context.Context, opts Options) error {
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	dataRoot, err := filepath.Abs(opts.DataRoot)
	if err != nil {
		return err
	}
	guestDir, err := filepath.Abs(opts.GuestDir)
	if err != nil {
		return err
	}
	scope, err := resolveProfileScope(opts.Scope, opts.ProfileDir)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dataRoot, 0o700); err != nil {
		return fmt.Errorf("wslbridge: create data root: %w", err)
	}
	distro, err := selectDistro(ctx, opts.Distro)
	if err != nil {
		return err
	}
	arch, err := distroArch(ctx, distro)
	if err != nil {
		return fmt.Errorf("wslbridge: %s: %w", distro, err)
	}
	source := filepath.Join(guestDir, guestBinaryName(arch))
	info, err := os.Stat(source)
	if err != nil {
		return fmt.Errorf("wslbridge: guest binary %s: %w", source, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("wslbridge: guest binary %s is not a regular file", source)
	}
	opts.Logger.Info("wsl distro selected", "distro", distro, "arch", arch, "scope", scope)
	// Enroll before the slow guest provisioning and legacy migration. The
	// one-time enrollment token is short-lived, and a large legacy database
	// import can otherwise outlive it before first enrollment.
	dataDir := filepath.Join(dataRoot, safeDistroName(distro))
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return fmt.Errorf("wslbridge: create identity dir: %w", err)
	}
	identity, err := ensureIdentity(ctx, opts, distro, arch, dataDir)
	if err != nil {
		return err
	}
	if err := provisionGuest(ctx, opts.Logger, distro, source, scope); err != nil {
		return err
	}
	// Chat is optional in WSL. Install the bridge and resolve a Node binary
	// from the user's login shell; when either is unavailable the guest keeps
	// serving terminal sessions without chat capabilities.
	bridgeNode := ""
	bridgeSource := filepath.Join(guestDir, guestBridgeName)
	if info, err := os.Stat(bridgeSource); err == nil && info.Mode().IsRegular() {
		if node := resolveGuestNode(ctx, distro); node != "" {
			if err := provisionGuestBridge(ctx, opts.Logger, distro, bridgeSource, scope); err != nil {
				opts.Logger.Warn("wsl chat bridge install failed", "error", err)
			} else {
				bridgeNode = node
			}
		} else {
			opts.Logger.Warn("wsl chat bridge disabled: node was not found in the guest")
		}
	}
	if strings.TrimSpace(opts.LegacyDB) != "" && !guestLocationExists(ctx, distro, scope) {
		if err := migrateGuest(ctx, opts, distro, scope); err != nil {
			// Migration is best-effort: a failure must not keep the host down.
			opts.Logger.Warn("wsl legacy migration failed", "error", err)
		}
	}
	return superviseGuest(ctx, opts, distro, scope, identity, bridgeNode)
}

// superviseGuest keeps the WSL guest host and its API bridge alive. A guest
// exit after a storage move runs the off-process migration before restarting;
// other exits restart with backoff.
func superviseGuest(ctx context.Context, opts Options, distro, scope string, identity host.Identity, bridgeNode string) error {
	backoff := time.Second
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		guest, err := startGuest(ctx, opts, distro, scope, identity, bridgeNode)
		if err != nil {
			opts.Logger.Warn("wsl guest start failed", "error", err)
			if !sleepContext(ctx, backoff) {
				return ctx.Err()
			}
			backoff = nextBackoff(backoff)
			continue
		}
		guestWS, err := dialGuest(ctx, guest)
		if err != nil {
			guest.Close()
			opts.Logger.Warn("wsl guest dial failed", "error", err)
			if !sleepContext(ctx, backoff) {
				return ctx.Err()
			}
			backoff = nextBackoff(backoff)
			continue
		}
		apiWS, err := dialAPI(ctx, identity, opts)
		if err != nil {
			guestWS.CloseNow()
			guest.Close()
			if errors.Is(err, errPermanent) {
				return err
			}
			opts.Logger.Warn("wsl api dial failed", "error", err)
			if !sleepContext(ctx, backoff) {
				return ctx.Err()
			}
			backoff = nextBackoff(backoff)
			continue
		}
		backoff = time.Second
		opts.Logger.Info("wsl bridge connected", "distro", distro, "hostId", identity.HostID)
		pumpErr := pump(ctx, apiWS, guestWS)
		guestWS.CloseNow()
		apiWS.CloseNow()
		guest.Close()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		opts.Logger.Warn("wsl bridge disconnected", "error", pumpErr)
		if guestHasPendingMove(ctx, distro, scope) {
			if err := runGuestStorageMove(ctx, opts.Logger, distro, scope); err != nil {
				opts.Logger.Warn("wsl storage move failed", "error", err)
			}
		}
		if !sleepContext(ctx, time.Second) {
			return ctx.Err()
		}
	}
}

func nextBackoff(current time.Duration) time.Duration {
	next := current * 2
	if next > 10*time.Second {
		return 10 * time.Second
	}
	return next
}

func sleepContext(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func guestHasPendingMove(ctx context.Context, distro, scope string) bool {
	cmd := wslShellCommand(ctx, distro,
		`test -f "$HOME/.icode/locations/$1.json.pending" && printf yes || true`, scope)
	out, err := cmd.Output()
	return err == nil && strings.TrimSpace(string(out)) == "yes"
}

func guestLocationExists(ctx context.Context, distro, scope string) bool {
	cmd := wslShellCommand(ctx, distro,
		`test -f "$HOME/.icode/locations/$1.json" && printf yes || true`, scope)
	out, err := cmd.Output()
	return err == nil && strings.TrimSpace(string(out)) == "yes"
}

func runGuestStorageMove(ctx context.Context, logger *slog.Logger, distro, scope string) error {
	script := `set -e
pending="$HOME/.icode/locations/$1.json.pending"
"$HOME/.icode/host/$1/icodelet" storage-move --pending-file "$pending"`
	cmd := wslShellCommand(ctx, distro, script, scope)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		_ = wslShellCommand(ctx, distro, `rm -f "$HOME/.icode/locations/$1.json.pending"`, scope).Run()
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(stderr.String()))
	}
	if line := strings.TrimSpace(stdout.String()); line != "" {
		logger.Info("wsl storage move complete", "result", line)
	}
	return nil
}

func selectDistro(ctx context.Context, requested string) (string, error) {
	requested = strings.TrimSpace(requested)
	out, err := wslList(ctx, "-l", "-v")
	if err == nil {
		names, defaultName := parseDistroTable(decodeWSLOutput(out))
		if len(names) > 0 {
			return chooseDistro(names, defaultName, requested)
		}
	}
	plain, plainErr := wslList(ctx, "-l", "-q")
	if plainErr == nil {
		names := parseDistroList(decodeWSLOutput(plain))
		if len(names) > 0 {
			return chooseDistro(names, names[0], requested)
		}
	}
	if err != nil {
		return "", fmt.Errorf("wslbridge: list WSL distributions: %w", err)
	}
	if plainErr != nil {
		return "", fmt.Errorf("wslbridge: list WSL distributions: %w", plainErr)
	}
	return "", errors.New("wslbridge: no WSL distributions found")
}

func chooseDistro(names []string, defaultName, requested string) (string, error) {
	if requested != "" {
		for _, name := range names {
			if strings.EqualFold(name, requested) {
				return name, nil
			}
		}
		return "", fmt.Errorf("wslbridge: WSL distribution %q not found (available: %s)", requested, strings.Join(names, ", "))
	}
	if defaultName != "" {
		return defaultName, nil
	}
	return names[0], nil
}

// parseDistroArch maps uname -m output.
func distroArch(ctx context.Context, distro string) (string, error) {
	out, err := wslExec(ctx, distro, "uname", "-m")
	if err != nil {
		return "", err
	}
	return mapArch(string(out))
}

func resolveGuestNode(ctx context.Context, distro string) string {
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(callCtx, "wsl.exe", "-d", distro, "--exec", "bash", "-lic",
		"command -v node 2>/dev/null || command -v nodejs 2>/dev/null", "bash")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return nodePathFromLoginOutput(decodeWSLOutput(out))
}

func nodePathFromLoginOutput(output string) string {
	lines := strings.Split(output, "\n")
	for index := len(lines) - 1; index >= 0; index-- {
		candidate := strings.TrimSpace(lines[index])
		if !strings.HasPrefix(candidate, "/") {
			continue
		}
		switch filepath.Base(candidate) {
		case "node", "nodejs":
			return candidate
		}
	}
	return ""
}

func provisionGuestBridge(ctx context.Context, logger *slog.Logger, distro, source, scope string) error {
	sum, err := fileSHA256(source)
	if err != nil {
		return err
	}
	check := `test -f "$HOME/.icode/host/$1/icode-bridge.mjs" && test "$(cat "$HOME/.icode/host/$1/icode-bridge.mjs.sha256" 2>/dev/null)" = "$2"`
	checkCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	checkErr := wslShellCommand(checkCtx, distro, check, scope, sum).Run()
	cancel()
	if checkErr == nil {
		return nil
	}
	copyScript := `set -e
root="$HOME/.icode/host/$1"
mkdir -p "$root"
cat > "$root/icode-bridge.mjs.new"
mv "$root/icode-bridge.mjs.new" "$root/icode-bridge.mjs"
printf '%s' "$2" > "$root/icode-bridge.mjs.sha256"`
	copyCtx, cancelCopy := context.WithTimeout(ctx, 3*time.Minute)
	defer cancelCopy()
	cmd := wslShellCommand(copyCtx, distro, copyScript, scope, sum)
	file, err := os.Open(source)
	if err != nil {
		return err
	}
	defer file.Close()
	cmd.Stdin = file
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("wslbridge: install chat bridge: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	logger.Info("wsl chat bridge installed", "sha256", sum)
	return nil
}

func provisionGuest(ctx context.Context, logger *slog.Logger, distro, source, scope string) error {
	sum, err := fileSHA256(source)
	if err != nil {
		return err
	}
	check := `test -x "$HOME/.icode/host/$1/icodelet" && test "$(cat "$HOME/.icode/host/$1/icodelet.sha256" 2>/dev/null)" = "$2"`
	checkCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	checkErr := wslShellCommand(checkCtx, distro, check, scope, sum).Run()
	cancel()
	if checkErr == nil {
		logger.Info("wsl guest binary current", "sha256", sum)
		return nil
	}
	copyScript := `set -e
root="$HOME/.icode/host/$1"
mkdir -p "$root"
cat > "$root/icodelet.new"
chmod 700 "$root/icodelet.new"
mv "$root/icodelet.new" "$root/icodelet"
printf '%s' "$2" > "$root/icodelet.sha256"`
	copyCtx, cancelCopy := context.WithTimeout(ctx, 3*time.Minute)
	defer cancelCopy()
	cmd := wslShellCommand(copyCtx, distro, copyScript, scope, sum)
	file, err := os.Open(source)
	if err != nil {
		return err
	}
	defer file.Close()
	cmd.Stdin = file
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("wslbridge: install guest binary: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	logger.Info("wsl guest binary installed", "sha256", sum)
	return nil
}

// migrateGuest snapshots the legacy Windows profile database and imports the
// rows that belong to this distro into the guest host database. The snapshot
// is written inside the guest host directory as a temporary file and removed
// by the import script.
func migrateGuest(ctx context.Context, opts Options, distro, scope string) error {
	source := strings.TrimSpace(opts.LegacyDB)
	if source == "" {
		return nil
	}
	if _, err := os.Stat(source); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			opts.Logger.Info("wsl legacy database not present; skipping import", "path", source)
			return nil
		}
		return err
	}
	temp, err := os.CreateTemp("", "icode-legacy-*.sqlite")
	if err != nil {
		return err
	}
	tempName := temp.Name()
	if err := temp.Close(); err != nil {
		return err
	}
	defer os.Remove(tempName)
	if err := legacy.Snapshot(ctx, source, tempName); err != nil {
		return fmt.Errorf("snapshot legacy database: %w", err)
	}
	file, err := os.Open(tempName)
	if err != nil {
		return err
	}
	defer file.Close()

	copyScript := `set -e
root="$HOME/.icode/host/$1"
mkdir -p "$root"
cat > "$root/.icode-legacy.sqlite"`
	copyCtx, cancelCopy := context.WithTimeout(ctx, 3*time.Minute)
	defer cancelCopy()
	copyCmd := wslShellCommand(copyCtx, distro, copyScript, scope)
	copyCmd.Stdin = file
	var copyErr bytes.Buffer
	copyCmd.Stderr = &copyErr
	if err := copyCmd.Run(); err != nil {
		return fmt.Errorf("copy legacy database into WSL: %w: %s", err, strings.TrimSpace(copyErr.String()))
	}
	defer func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		_ = wslShellCommand(cleanupCtx, distro, `rm -f "$HOME/.icode/host/$1/.icode-legacy.sqlite"`, scope).Run()
	}()

	migrateScript := `set -e
root="$HOME/.icode/host/$1"
trap 'rm -f "$root/.icode-legacy.sqlite"' EXIT
"$root/icodelet" migrate --legacy-db "$root/.icode-legacy.sqlite" --data-dir "$root" --host-kind wsl --distro "$2"`
	migrateCtx, cancelMigrate := context.WithTimeout(ctx, 10*time.Minute)
	defer cancelMigrate()
	cmd := wslShellCommand(migrateCtx, distro, migrateScript, scope, distro)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("guest migration: %w: %s %s", err, strings.TrimSpace(stdout.String()), strings.TrimSpace(stderr.String()))
	}
	if line := strings.TrimSpace(stdout.String()); line != "" {
		opts.Logger.Info("wsl legacy migration complete", "result", line)
	}
	return nil
}

func ensureIdentity(ctx context.Context, opts Options, distro, arch, dataDir string) (host.Identity, error) {
	identity, err := host.LoadIdentity(dataDir)
	if err == nil {
		identity.APIURL = opts.APIURL
		identity.CAFile = opts.CAFile
		if err := host.SaveIdentity(dataDir, identity); err != nil {
			return host.Identity{}, err
		}
		return identity, nil
	}
	if !errors.Is(err, host.ErrNotEnrolled) {
		return host.Identity{}, err
	}
	token := strings.TrimSpace(os.Getenv("ICODE_ENROLL_TOKEN"))
	if token == "" {
		return host.Identity{}, errors.New("wslbridge: ICODE_ENROLL_TOKEN is required for first enrollment")
	}
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = displayName(distro)
	}
	identity, err = host.Enroll(ctx, host.EnrollOptions{
		APIURL: opts.APIURL, Token: token, Name: name, DataDir: dataDir,
		CAFile: opts.CAFile, Version: opts.Version, Platform: "linux", Arch: arch,
	})
	if err != nil {
		return host.Identity{}, err
	}
	opts.Logger.Info("wsl host enrolled", "distro", distro, "hostId", identity.HostID)
	return identity, nil
}

type guestProcess struct {
	cmd       *exec.Cmd
	cancel    context.CancelFunc
	distro    string
	port      int
	secret    string
	proxy     net.Listener
	waitCh    <-chan error
	lines     <-chan string
	logger    *slog.Logger
	closeOnce sync.Once
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

const maxLockedBuffer = 64 << 10

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(p) >= maxLockedBuffer {
		b.buf.Reset()
		_, _ = b.buf.Write(p[len(p)-maxLockedBuffer:])
		return len(p), nil
	}
	if b.buf.Len()+len(p) > maxLockedBuffer {
		current := append([]byte(nil), b.buf.Bytes()...)
		drop := b.buf.Len() + len(p) - maxLockedBuffer
		b.buf.Reset()
		_, _ = b.buf.Write(current[drop:])
	}
	_, _ = b.buf.Write(p)
	return len(p), nil
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (g *guestProcess) Close() {
	g.closeOnce.Do(func() {
		g.cancel()
		if g.proxy != nil {
			_ = g.proxy.Close()
		}
		if g.cmd.Process != nil {
			_ = g.cmd.Process.Kill()
		}
		select {
		case <-g.waitCh:
		case <-time.After(3 * time.Second):
		}
	})
}

// apiProxyTarget turns the Windows loopback API URL into a TCP host:port
// target for the local forwarder.
func apiProxyTarget(apiURL string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(apiURL))
	if err != nil || parsed.Hostname() == "" {
		return "", fmt.Errorf("invalid API URL %q", apiURL)
	}
	port := parsed.Port()
	if port == "" {
		if parsed.Scheme == "http" {
			port = "80"
		} else {
			port = "443"
		}
	}
	return net.JoinHostPort(parsed.Hostname(), port), nil
}

// guestDefaultGateway returns the Windows host address as seen from inside
// the WSL guest. An empty string means it could not be determined.
func guestDefaultGateway(ctx context.Context, distro string) string {
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := wslExec(callCtx, distro, "sh", "-c", `ip -4 route show default 2>/dev/null | awk '{print $3; exit}'`)
	if err != nil {
		return ""
	}
	value := strings.TrimSpace(decodeWSLOutput(out))
	if net.ParseIP(value) == nil {
		return ""
	}
	return value
}

// startGuestAPIProxy listens on a Windows address reachable from the guest
// and forwards raw TLS bytes to the loopback API. The guest host forwards
// 127.0.0.1:<random> to it so Bot CLI traffic keeps the 127.0.0.1 certificate
// identity. Bind the WSL-facing interface when possible, falling back to
// loopback for mirrored networking.
func startGuestAPIProxy(ctx context.Context, opts Options, distro string) (string, net.Listener) {
	target, err := apiProxyTarget(opts.APIURL)
	if err != nil {
		opts.Logger.Warn("wsl bot API proxy disabled", "error", err)
		return "", nil
	}
	hosts := make([]string, 0, 2)
	if gateway := guestDefaultGateway(ctx, distro); gateway != "" {
		hosts = append(hosts, gateway)
	}
	hosts = append(hosts, "127.0.0.1")
	seen := make(map[string]bool, len(hosts))
	for _, host := range hosts {
		if seen[host] {
			continue
		}
		seen[host] = true
		ln, listenErr := net.Listen("tcp", net.JoinHostPort(host, "0"))
		if listenErr != nil {
			continue
		}
		netproxy.Serve(ctx, ln, target)
		opts.Logger.Info("wsl bot API proxy listening", "addr", ln.Addr().String(), "target", target)
		return ln.Addr().String(), ln
	}
	opts.Logger.Warn("wsl bot API proxy disabled", "error", "no reachable listen address")
	return "", nil
}

func provisionGuestCA(ctx context.Context, distro, scope, caFile string) error {
	data, err := os.ReadFile(caFile)
	if err != nil {
		return err
	}
	callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	script := `set -e
root="$HOME/.icode/host/$1"
mkdir -p "$root"
umask 077
cat > "$root/api-ca.pem"`
	cmd := wslShellCommand(callCtx, distro, script, scope)
	cmd.Stdin = bytes.NewReader(data)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("wslbridge: install API CA: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func startGuest(ctx context.Context, opts Options, distro, scope string, identity host.Identity, bridgeNode string) (*guestProcess, error) {
	secretBytes := make([]byte, 32)
	if _, err := rand.Read(secretBytes); err != nil {
		return nil, err
	}
	secret := hex.EncodeToString(secretBytes)
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = identity.Name
	}
	if name == "" {
		name = displayName(distro)
	}
	guestCtx, cancel := context.WithCancel(ctx)
	caArg := ""
	if strings.TrimSpace(opts.CAFile) != "" {
		if err := provisionGuestCA(guestCtx, distro, scope, opts.CAFile); err != nil {
			opts.Logger.Warn("wsl guest API CA install failed", "error", err)
		} else {
			caArg = ` --api-ca "$HOME/.icode/host/$1/api-ca.pem"`
		}
	}
	proxyAddr, proxyLn := startGuestAPIProxy(guestCtx, opts, distro)
	script := `mkdir -p "$HOME/.icode/locations"
exec "$HOME/.icode/host/$1/icodelet" run --serve 0.0.0.0:0 --host-id "$2" --host-name "$3" --data-dir "$HOME/.icode/host/$1" --worktree-root "$HOME/.icode/worktrees/$1" --location-file "$HOME/.icode/locations/$1.json"`
	args := []string{scope, identity.HostID, name}
	addArg := func(value string) string {
		args = append(args, value)
		return "$" + strconv.Itoa(len(args))
	}
	if bridgeNode != "" {
		script += ` --bridge-node "` + addArg(bridgeNode) + `" --bridge-script "$HOME/.icode/host/$1/icode-bridge.mjs"`
	}
	if proxyAddr != "" {
		script += ` --api-proxy "` + addArg(proxyAddr) + `"`
	}
	script += caArg
	cmd := wslShellCommand(guestCtx, distro, script, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		if proxyLn != nil {
			_ = proxyLn.Close()
		}
		cancel()
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		if proxyLn != nil {
			_ = proxyLn.Close()
		}
		cancel()
		return nil, err
	}
	var stderr lockedBuffer
	cmd.Stderr = io.MultiWriter(&stderr, os.Stderr)
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("wslbridge: start guest: %w", err)
	}
	if _, err := io.WriteString(stdin, secret+"\n"); err != nil {
		cancel()
		_ = cmd.Process.Kill()
		return nil, fmt.Errorf("wslbridge: send bridge secret: %w", err)
	}
	_ = stdin.Close()

	lines := make(chan string, 16)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 64*1024), 1024*1024)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
	}()
	waitCh := make(chan error, 1)
	go func() {
		waitCh <- cmd.Wait()
	}()

	timer := time.NewTimer(60 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			cancel()
			_ = cmd.Process.Kill()
			return nil, ctx.Err()
		case <-timer.C:
			cancel()
			_ = cmd.Process.Kill()
			return nil, fmt.Errorf("wslbridge: guest did not become ready: %s", strings.TrimSpace(stderr.String()))
		case err := <-waitCh:
			cancel()
			if err == nil {
				err = errors.New("guest exited before ready")
			}
			return nil, fmt.Errorf("wslbridge: guest exited before ready: %w: %s", err, strings.TrimSpace(stderr.String()))
		case line, ok := <-lines:
			if !ok {
				cancel()
				_ = cmd.Process.Kill()
				return nil, fmt.Errorf("wslbridge: guest output closed before ready: %s", strings.TrimSpace(stderr.String()))
			}
			port, parseErr := parseReady(line)
			if parseErr != nil {
				opts.Logger.Info("wsl guest", "line", line)
				continue
			}
			guest := &guestProcess{
				cmd: cmd, cancel: cancel, distro: distro, port: port, secret: secret,
				proxy: proxyLn, waitCh: waitCh, lines: lines, logger: opts.Logger,
			}
			go guest.drainLines()
			opts.Logger.Info("wsl guest ready", "distro", distro, "port", port)
			return guest, nil
		}
	}
}

func (g *guestProcess) drainLines() {
	for line := range g.lines {
		g.logger.Info("wsl guest", "line", line)
	}
}

func dialGuest(ctx context.Context, guest *guestProcess) (*websocket.Conn, error) {
	ws, err := dialGuestAddress(ctx, guest, "127.0.0.1")
	if err == nil {
		return ws, nil
	}
	lastErr := err
	for _, ip := range guestIPs(ctx, guest) {
		ws, err = dialGuestAddress(ctx, guest, ip)
		if err == nil {
			return ws, nil
		}
		lastErr = err
	}
	return nil, fmt.Errorf("wslbridge: connect guest: %w", lastErr)
}

func dialGuestAddress(ctx context.Context, guest *guestProcess, host string) (*websocket.Conn, error) {
	address := net.JoinHostPort(host, strconv.Itoa(guest.port))
	dialCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ws, resp, err := websocket.Dial(dialCtx, "ws://"+address+"/host", &websocket.DialOptions{
		HTTPHeader:      http.Header{bridgeHeader: []string{guest.secret}},
		Subprotocols:    []string{protocol.Subprotocol},
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}
		return nil, err
	}
	if ws.Subprotocol() != protocol.Subprotocol {
		ws.CloseNow()
		return nil, fmt.Errorf("wslbridge: guest did not negotiate %s", protocol.Subprotocol)
	}
	ws.SetReadLimit(protocol.MaxFrameBytes)
	return ws, nil
}

func guestIPs(ctx context.Context, guest *guestProcess) []string {
	out, err := wslExec(ctx, guest.distro, "hostname", "-I")
	if err != nil {
		return nil
	}
	var ips []string
	for _, value := range strings.Fields(string(out)) {
		if value == "127.0.0.1" || value == "::1" || strings.Contains(value, ":") {
			continue
		}
		ips = append(ips, value)
	}
	return ips
}

var errPermanent = errors.New("wslbridge: permanent error")

func dialAPI(ctx context.Context, identity host.Identity, opts Options) (*websocket.Conn, error) {
	url, err := host.APIWebSocketURL(identity.APIURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errPermanent, err)
	}
	client, err := host.NewHTTPClient(opts.CAFile)
	if err != nil {
		return nil, err
	}
	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	ws, resp, err := websocket.Dial(dialCtx, url, &websocket.DialOptions{
		HTTPHeader:      http.Header{"Authorization": []string{"Bearer " + identity.HostToken}},
		Subprotocols:    []string{protocol.Subprotocol},
		HTTPClient:      client,
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}
		if resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden) {
			return nil, fmt.Errorf("%w: connect icode-api: HTTP %d", errPermanent, resp.StatusCode)
		}
		return nil, fmt.Errorf("wslbridge: connect icode-api: %w", err)
	}
	if ws.Subprotocol() != protocol.Subprotocol {
		ws.CloseNow()
		return nil, fmt.Errorf("wslbridge: icode-api did not negotiate %s", protocol.Subprotocol)
	}
	ws.SetReadLimit(protocol.MaxFrameBytes)
	return ws, nil
}

func wslList(ctx context.Context, args ...string) ([]byte, error) {
	callCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(callCtx, "wsl.exe", args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return out, fmt.Errorf("%w: %s", err, strings.TrimSpace(decodeWSLOutput(out)))
	}
	return out, nil
}

func wslExec(ctx context.Context, distro string, args ...string) ([]byte, error) {
	callCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	all := []string{"-d", distro, "--exec"}
	all = append(all, args...)
	cmd := exec.CommandContext(callCtx, "wsl.exe", all...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("wsl.exe %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

func wslShellCommand(ctx context.Context, distro, script string, args ...string) *exec.Cmd {
	all := []string{"-d", distro, "--exec", "sh", "-lc", script, "sh"}
	all = append(all, args...)
	cmd := exec.CommandContext(ctx, "wsl.exe", all...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}

func fileSHA256(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}
