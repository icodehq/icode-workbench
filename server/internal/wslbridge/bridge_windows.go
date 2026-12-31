//go:build windows

package wslbridge

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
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
	if err := provisionGuestRuntime(ctx, opts.Logger, distro, guestDir, scope, opts.Version, arch); err != nil {
		opts.Logger.Warn("wsl guest runtime staging failed", "error", err)
	}
	if strings.TrimSpace(opts.LegacyDB) != "" && !guestLocationExists(ctx, distro, scope) {
		if err := migrateGuest(ctx, opts, distro, scope); err != nil {
			// Migration is best-effort: a failure must not keep the host down.
			opts.Logger.Warn("wsl legacy migration failed", "error", err)
		}
	}
	return superviseGuest(ctx, opts, distro, scope, identity, bridgeNode)
}

// superviseGuest keeps the WSL tunnel connected. The guest host runs
// independently inside WSL and survives bridge/API/tunnel reconnects; this
// loop reconnects to its stable registry port and to icode-api with backoff.
func superviseGuest(ctx context.Context, opts Options, distro, scope string, identity host.Identity, bridgeNode string) error {
	backoff := time.Second
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		guest, err := ensureGuestHost(ctx, opts, distro, scope, identity, bridgeNode)
		if err != nil {
			opts.Logger.Warn("wsl guest host ensure failed", "error", err)
			if !sleepContext(ctx, backoff) {
				return ctx.Err()
			}
			backoff = nextBackoff(backoff)
			continue
		}
		guestWS, err := dialGuest(ctx, guest)
		if err != nil {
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
		opts.Logger.Info("wsl bridge connected", "distro", distro, "hostId", identity.HostID, "guestVersion", guest.version)
		pumpErr := pump(ctx, apiWS, guestWS)
		guestWS.CloseNow()
		apiWS.CloseNow()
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

// provisionGuestRuntime stages the guest runtime version slot under
// $HOME/.icode/runtime/versions/<version>/ (icodelet, icode-sessiond, bridge)
// and updates current.json so the guest host and daemon slots read the same
// version. Older version directories are kept for running daemon slots.
func provisionGuestRuntime(ctx context.Context, logger *slog.Logger, distro, guestDir, scope, version, arch string) error {
	if strings.TrimSpace(version) == "" {
		version = "dev"
	}
	sessiondSource := filepath.Join(guestDir, "icode-sessiond-linux-"+arch)
	if info, err := os.Stat(sessiondSource); err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("guest sessiond binary unavailable: %s", sessiondSource)
	}
	sum, err := fileSHA256(sessiondSource)
	if err != nil {
		return err
	}
	verDir := "$HOME/.icode/runtime/versions/" + version
	checkScript := `test -x "` + verDir + `/icode-sessiond" && test "$(cat "` + verDir + `/icode-sessiond.sha256" 2>/dev/null)" = "` + sum + `"`
	checkCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	checkErr := wslShellCommand(checkCtx, distro, checkScript).Run()
	cancel()
	if checkErr != nil {
		copyScript := `set -e
dir="` + verDir + `"
mkdir -p "$dir"
cat > "$dir/icode-sessiond.new"
chmod 700 "$dir/icode-sessiond.new"
mv "$dir/icode-sessiond.new" "$dir/icode-sessiond"
printf '%s' '` + sum + `' > "$dir/icode-sessiond.sha256"`
		copyCtx, cancelCopy := context.WithTimeout(ctx, 3*time.Minute)
		defer cancelCopy()
		cmd := wslShellCommand(copyCtx, distro, copyScript)
		file, err := os.Open(sessiondSource)
		if err != nil {
			return err
		}
		cmd.Stdin = file
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		err = cmd.Run()
		_ = file.Close()
		if err != nil {
			return fmt.Errorf("wslbridge: install guest sessiond: %w: %s", err, strings.TrimSpace(stderr.String()))
		}
	}
	// Copy icodelet + bridge from the already-provisioned stable paths, then
	// write guest current.json and a manifest compatible with runtime slots.
	script := `set -e
dir="` + verDir + `"
mkdir -p "$dir"
cp "$HOME/.icode/host/` + scope + `/icodelet" "$dir/icodelet"
chmod 700 "$dir/icodelet"
if [ -f "$HOME/.icode/host/` + scope + `/icode-bridge.mjs" ]; then
  cp "$HOME/.icode/host/` + scope + `/icode-bridge.mjs" "$dir/icode-bridge.mjs"
fi
mkdir -p "$HOME/.icode/runtime/state"
cat > "$dir/manifest.json" <<'JSON'
{
  "version": "` + version + `",
  "apiVersion": "` + version + `",
  "hostVersion": "` + version + `",
  "daemonVersion": "` + version + `",
  "apiProtocol": {"min": 2, "max": 3},
  "hostProtocol": {"min": 2, "max": 3},
  "daemonProtocol": {"min": 1, "max": 1},
  "components": {"icodelet": {"path": "icodelet", "sha256": ""}, "icode-sessiond": {"path": "icode-sessiond", "sha256": ""}}
}
JSON
printf '%s\n' '{"apiVersion":"` + version + `","hostVersion":"` + version + `","daemonVersion":"` + version + `","supervisorVersion":"` + version + `"}' > "$HOME/.icode/runtime/current.json"
printf '%s\n' '` + version + `' > "$HOME/.icode/runtime/current-version"`
	runCtx, cancelRun := context.WithTimeout(ctx, 2*time.Minute)
	defer cancelRun()
	cmd := wslShellCommand(runCtx, distro, script)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("wslbridge: stage guest runtime %s: %w: %s", version, err, strings.TrimSpace(stderr.String()))
	}
	logger.Info("wsl guest runtime staged", "version", version, "dir", verDir)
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
	distro       string
	port         int
	secret       string
	version      string
	pid          int
	processStart string
}

// Close is intentionally a no-op: the guest host runs independently inside
// WSL. Tunnel/API reconnects must not stop it or its daemon-owned sessions.
func (g *guestProcess) Close() {}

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

// resolveBridgeAPIEndpoint prefers the runtime manager's endpoint record so a
// long-lived bridge follows API restarts that land on a new loopback port. It
// falls back to the bridge start arguments / enrolled identity.
func resolveBridgeAPIEndpoint(opts Options, identity host.Identity) (string, string) {
	apiURL := strings.TrimSpace(opts.APIURL)
	caFile := strings.TrimSpace(opts.CAFile)
	if dir := strings.TrimSpace(opts.ProfileDir); dir != "" {
		var endpoint struct {
			APIURL string `json:"apiUrl"`
			CAPath string `json:"caPath"`
		}
		if data, err := os.ReadFile(filepath.Join(dir, "runtime-endpoint.json")); err == nil && json.Unmarshal(data, &endpoint) == nil {
			if strings.TrimSpace(endpoint.APIURL) != "" {
				apiURL = strings.TrimSpace(endpoint.APIURL)
			}
			if strings.TrimSpace(endpoint.CAPath) != "" {
				caFile = strings.TrimSpace(endpoint.CAPath)
			}
		}
	}
	if apiURL == "" {
		apiURL = identity.APIURL
	}
	return apiURL, caFile
}

// startGuestAPIProxy listens on a Windows address reachable from the guest
// and forwards raw TLS bytes to the loopback API. The port is persisted per
// distro so a restarted wsl-bridge keeps the same Bot CLI proxy endpoint.
func startGuestAPIProxy(ctx context.Context, opts Options, distro string, identity host.Identity) (string, net.Listener) {
	resolveTarget := func() (string, error) {
		apiURL, _ := resolveBridgeAPIEndpoint(opts, identity)
		return apiProxyTarget(apiURL)
	}
	target, err := resolveTarget()
	if err != nil {
		opts.Logger.Warn("wsl bot API proxy disabled", "error", err)
		return "", nil
	}
	portFile := filepath.Join(opts.DataRoot, safeDistroName(distro), "api-proxy.port")
	preferred := 0
	if data, readErr := os.ReadFile(portFile); readErr == nil {
		preferred, _ = strconv.Atoi(strings.TrimSpace(string(data)))
	}
	hosts := make([]string, 0, 2)
	if gateway := guestDefaultGateway(ctx, distro); gateway != "" {
		hosts = append(hosts, gateway)
	}
	hosts = append(hosts, "127.0.0.1")
	seen := make(map[string]bool, len(hosts))
	order := make([]string, 0, len(hosts))
	for _, host := range hosts {
		if seen[host] {
			continue
		}
		seen[host] = true
		order = append(order, host)
	}
	tryListen := func(port int) (net.Listener, string) {
		for _, host := range order {
			addr := net.JoinHostPort(host, strconv.Itoa(port))
			ln, listenErr := net.Listen("tcp", addr)
			if listenErr == nil {
				return ln, ln.Addr().String()
			}
		}
		return nil, ""
	}
	if preferred > 0 {
		if ln, addr := tryListen(preferred); ln != nil {
			netproxy.ServeDynamic(ctx, ln, resolveTarget)
			opts.Logger.Info("wsl bot API proxy listening", "addr", addr, "target", target)
			return addr, ln
		}
	}
	if ln, addr := tryListen(0); ln != nil {
		if tcp, ok := ln.Addr().(*net.TCPAddr); ok {
			_ = os.WriteFile(portFile, []byte(strconv.Itoa(tcp.Port)+"\n"), 0o600)
		}
		netproxy.ServeDynamic(ctx, ln, resolveTarget)
		opts.Logger.Info("wsl bot API proxy listening", "addr", addr, "target", target)
		return addr, ln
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

type guestRegistry struct {
	Port         int    `json:"port"`
	Address      string `json:"address"`
	PID          int    `json:"pid"`
	ProcessStart string `json:"processStart"`
	HostID       string `json:"hostId"`
	Version      string `json:"version"`
}

func shellSingleQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}

// guestHostDetachCommand launches the guest host so it survives the wsl.exe
// invocation exiting. WSL tears down processes left in the invocation's
// session as soon as wsl.exe returns, so the host must start a new session
// with setsid before the launcher shell exits. The shell stays alive briefly
// after spawning so the child wins the race to setsid/exec; without this the
// guest host dies before writing its registry and the WSL host stays offline.
func guestHostDetachCommand(launch string) string {
	return `if command -v setsid >/dev/null 2>&1; then
  setsid ` + launch + ` > "$dir/wsl-host.log" 2>&1 < /dev/null &
else
  nohup ` + launch + ` > "$dir/wsl-host.log" 2>&1 < /dev/null &
fi
echo "STARTED $!"
sleep 1`
}

// ensureGuestHost starts (or reuses) the independent guest host inside WSL.
// The host is detached with setsid and records a stable registry port. A
// version or launch-argument change stops the old host gracefully (host
// quiesce/detach) and starts the new one; guest daemon slots keep sessions.
func ensureGuestHost(ctx context.Context, opts Options, distro, scope string, identity host.Identity, bridgeNode string) (*guestProcess, error) {
	proxyAddr, proxyLn := startGuestAPIProxy(ctx, opts, distro, identity)
	_ = proxyLn // The proxy is owned by the wsl-bridge process; it persists for this process lifetime.
	caInstalled := false
	if strings.TrimSpace(opts.CAFile) != "" {
		candidate := `$dir/api-ca.pem`
		_ = candidate
		if err := provisionGuestCA(ctx, distro, scope, opts.CAFile); err == nil {
			caInstalled = true
		} else {
			opts.Logger.Warn("wsl guest API CA install failed", "error", err)
		}
	}
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = identity.Name
	}
	if name == "" {
		name = displayName(distro)
	}
	version := strings.TrimSpace(opts.Version)
	if version == "" {
		version = "dev"
	}
	dataDir := filepath.Join(opts.DataRoot, safeDistroName(distro))
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	verDir := "$HOME/.icode/runtime/versions/" + version
	sessiondPath := verDir + "/icode-sessiond"
	bridgePath := verDir + "/icode-bridge.mjs"
	wantParts := []string{
		version, identity.HostID, name, bridgeNode, proxyAddr, strconv.FormatBool(caInstalled),
	}

	var launch strings.Builder
	launch.WriteString(`"$HOME/.icode/runtime/versions/` + version + `/icodelet" wsl-host`)
	launch.WriteString(` --data-dir "$HOME/.icode/host/` + scope + `"`)
	launch.WriteString(` --worktree-root "$HOME/.icode/worktrees/` + scope + `"`)
	launch.WriteString(` --location-file "$HOME/.icode/locations/` + scope + `.json"`)
	launch.WriteString(` --registry "$HOME/.icode/host/` + scope + `/wsl-host.json"`)
	launch.WriteString(` --secret-file "$HOME/.icode/host/` + scope + `/wsl-host.secret"`)
	launch.WriteString(` --runtime-root "$HOME/.icode/runtime"`)
	launch.WriteString(` --host-id ` + shellSingleQuote(identity.HostID))
	launch.WriteString(` --host-name ` + shellSingleQuote(name))
	// Add optional flags only when present; the comparison signature captures
	// them so changing Node/proxy/CA restarts the guest host safely.
	optional := make([]string, 0, 4)
	if bridgeNode != "" {
		optional = append(optional, `--bridge-node `+shellSingleQuote(bridgeNode)+` --bridge-script "$HOME/.icode/runtime/versions/`+version+`/icode-bridge.mjs"`)
	}
	if proxyAddr != "" {
		optional = append(optional, `--api-proxy `+shellSingleQuote(proxyAddr))
	}
	if caInstalled {
		optional = append(optional, `--api-ca "$HOME/.icode/host/`+scope+`/api-ca.pem"`)
	}
	// Use the daemon slot binary when staging installed it; otherwise the host
	// keeps the legacy in-process session runtime.
	hasSessiond := false
	checkCtx, checkCancel := context.WithTimeout(ctx, 20*time.Second)
	checkCmd := wslShellCommand(checkCtx, distro, `test -x "$HOME/.icode/runtime/versions/`+version+`/icode-sessiond"`)
	checkErr := checkCmd.Run()
	checkCancel()
	if checkErr == nil {
		hasSessiond = true
	}
	wantParts = append(wantParts, strconv.FormatBool(hasSessiond))
	wantArgs := strings.Join(wantParts, "|")
	if hasSessiond {
		launch.WriteString(` --session-daemon "$HOME/.icode/runtime/versions/` + version + `/icode-sessiond"`)
	}
	if len(optional) > 0 {
		launch.WriteString(" " + strings.Join(optional, " "))
	}
	_ = sessiondPath
	_ = bridgePath
	script := `set -e
dir="$HOME/.icode/host/` + scope + `"
pidfile="$dir/wsl-host.pid"
verfile="$dir/wsl-host.version"
argsfile="$dir/wsl-host.args"
want_args=` + shellSingleQuote(wantArgs) + `
if [ -f "$pidfile" ]; then
  pid=$(cat "$pidfile" 2>/dev/null || true)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    oldver=$(cat "$verfile" 2>/dev/null || true)
    oldargs=$(cat "$argsfile" 2>/dev/null || true)
    if [ "$oldver" = ` + shellSingleQuote(version) + ` ] && [ "$oldargs" = "$want_args" ]; then
      echo "RUNNING $pid"
      exit 0
    fi
    kill -TERM "$pid" 2>/dev/null || true
    i=0
    while [ "$i" -lt 100 ] && kill -0 "$pid" 2>/dev/null; do
      sleep 0.1
      i=$((i+1))
    done
    kill -KILL "$pid" 2>/dev/null || true
  fi
fi
rm -f "$dir/wsl-host.json"
printf '%s' "$want_args" > "$argsfile"
` + guestHostDetachCommand(launch.String())
	cmd := wslShellCommand(ctx, distro, script)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("wslbridge: start guest host: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	opts.Logger.Info("wsl guest host command", "result", strings.TrimSpace(stdout.String()))
	// Wait for the registry file written by the detached guest host.
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		catCtx, catCancel := context.WithTimeout(ctx, 15*time.Second)
		raw, err := wslShellCommand(catCtx, distro, `cat "$HOME/.icode/host/`+scope+`/wsl-host.json"`).Output()
		catCancel()
		if err == nil {
			var reg guestRegistry
			if json.Unmarshal(bytes.TrimSpace(raw), &reg) == nil && reg.Port > 0 {
				secCtx, secCancel := context.WithTimeout(ctx, 15*time.Second)
				secretRaw, secretErr := wslShellCommand(secCtx, distro, `cat "$HOME/.icode/host/`+scope+`/wsl-host.secret"`).Output()
				secCancel()
				if secretErr == nil {
					secret := strings.TrimSpace(string(secretRaw))
					if secret != "" {
						return &guestProcess{
							distro: distro, port: reg.Port, secret: secret,
							version: reg.Version, pid: reg.PID, processStart: reg.ProcessStart,
						}, nil
					}
				}
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	tailCtx, tailCancel := context.WithTimeout(ctx, 15*time.Second)
	logTail, _ := wslShellCommand(tailCtx, distro, `tail -n 20 "$HOME/.icode/host/`+scope+`/wsl-host.log"`).Output()
	tailCancel()
	return nil, fmt.Errorf("wslbridge: guest host did not publish registry: %s", strings.TrimSpace(string(logTail)))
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
	apiURL, caFile := resolveBridgeAPIEndpoint(opts, identity)
	url, err := host.APIWebSocketURL(apiURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errPermanent, err)
	}
	client, err := host.NewHTTPClient(caFile)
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
