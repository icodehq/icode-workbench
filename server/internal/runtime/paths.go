package runtime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// unixSocketPathLimit stays below macOS's ~104-byte sun_path limit and leaves
// room for the trailing NUL. Socket paths longer than this use a short,
// per-user directory derived from the runtime root.
const unixSocketPathLimit = 100

// DefaultProfileDir mirrors desktop/main.cjs: legacy appData/iCode unless
// ICODE_PROFILE_DIR overrides it.
func DefaultProfileDir() string {
	if value := strings.TrimSpace(os.Getenv("ICODE_PROFILE_DIR")); value != "" {
		if abs, err := filepath.Abs(value); err == nil {
			return abs
		}
		return value
	}
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "iCode")
}

// DefaultRuntimeRoot is intentionally outside the app install directory and
// the host data directory so UI installers and storage moves never touch
// running binaries.
func DefaultRuntimeRoot() string {
	if value := strings.TrimSpace(os.Getenv("ICODE_RUNTIME_DIR")); value != "" {
		if abs, err := filepath.Abs(value); err == nil {
			return abs
		}
		return value
	}
	switch runtime.GOOS {
	case "windows":
		if local := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); local != "" {
			return filepath.Join(local, "iCode", "runtime")
		}
		fallthrough
	case "darwin":
		home, _ := os.UserHomeDir()
		return filepath.Join(home, "Library", "Application Support", "iCode", "runtime")
	default:
		if data := strings.TrimSpace(os.Getenv("XDG_DATA_HOME")); data != "" {
			return filepath.Join(data, "iCode", "runtime")
		}
		home, _ := os.UserHomeDir()
		return filepath.Join(home, ".local", "share", "iCode", "runtime")
	}
}

// HostDataDir resolves the host data directory, honoring the movable
// host-location pointer from the legacy profile.
func HostDataDir(profile string) string {
	type location struct {
		DataDir string `json:"dataDir"`
	}
	if raw, err := os.ReadFile(filepath.Join(profile, "host-location.json")); err == nil {
		var loc location
		if json.Unmarshal(raw, &loc) == nil && loc.DataDir != "" && filepath.IsAbs(loc.DataDir) {
			return filepath.Clean(loc.DataDir)
		}
	}
	return filepath.Clean(profile)
}

type Paths struct {
	ProfileDir  string
	RuntimeRoot string
	HostDataDir string
}

func ResolvePaths(profileDir, runtimeRoot string) Paths {
	if strings.TrimSpace(profileDir) == "" {
		profileDir = DefaultProfileDir()
	}
	if abs, err := filepath.Abs(profileDir); err == nil {
		profileDir = abs
	}
	if strings.TrimSpace(runtimeRoot) == "" {
		runtimeRoot = DefaultRuntimeRoot()
	}
	if abs, err := filepath.Abs(runtimeRoot); err == nil {
		runtimeRoot = abs
	}
	return Paths{ProfileDir: filepath.Clean(profileDir), RuntimeRoot: filepath.Clean(runtimeRoot), HostDataDir: HostDataDir(profileDir)}
}

func (p Paths) VersionsDir() string        { return filepath.Join(p.RuntimeRoot, "versions") }
func (p Paths) VersionDir(v string) string { return filepath.Join(p.VersionsDir(), v) }
func (p Paths) StateDir() string           { return filepath.Join(p.RuntimeRoot, "state") }
func (p Paths) PinsDir() string            { return filepath.Join(p.RuntimeRoot, "pins") }
func (p Paths) ProcessesDir() string       { return filepath.Join(p.StateDir(), "processes") }
func (p Paths) CurrentFile() string        { return filepath.Join(p.RuntimeRoot, "current.json") }
func (p Paths) AvailableFile() string      { return filepath.Join(p.RuntimeRoot, "state", "available.json") }
func (p Paths) ManagerSocket() string {
	candidate := filepath.Join(p.StateDir(), "manager.sock")
	if runtime.GOOS == "windows" || len(candidate) <= unixSocketPathLimit {
		return candidate
	}
	// Deep runtime roots (CI temp dirs, relocated profiles) can exceed macOS's
	// sun_path limit. The manager and CLI derive the same short path from the
	// runtime root; localipc.Listen creates/chmods the per-user directory 0700.
	sum := sha256.Sum256([]byte(filepath.Clean(p.RuntimeRoot)))
	short := hex.EncodeToString(sum[:])[:12]
	dir := filepath.Join(os.TempDir(), fmt.Sprintf("icode-rt-%d", os.Getuid()))
	return filepath.Join(dir, short+".sock")
}
func (p Paths) ManagerTokenFile() string { return filepath.Join(p.StateDir(), "manager.token") }
func (p Paths) EndpointFile() string     { return filepath.Join(p.ProfileDir, "runtime-endpoint.json") }
func (p Paths) APIPortFile() string      { return filepath.Join(p.StateDir(), "api-port.json") }
func (p Paths) UpdateFile() string       { return filepath.Join(p.StateDir(), "update.json") }
func (p Paths) ContinuityFile() string   { return filepath.Join(p.StateDir(), "continuity.json") }
func (p Paths) DesiredFile() string      { return filepath.Join(p.StateDir(), "desired.json") }
func (p Paths) SettingsFile() string     { return filepath.Join(p.ProfileDir, "settings", "runtime.json") }
func (p Paths) BackupDir() string        { return filepath.Join(p.ProfileDir, "backups") }
func (p Paths) LogsDir() string          { return filepath.Join(p.ProfileDir, "logs") }
func (p Paths) SessiondDir() string      { return filepath.Join(p.HostDataDir, "sessiond") }
func (p Paths) SessiondSlotsDir() string { return filepath.Join(p.SessiondDir(), "slots") }
func (p Paths) LauncherPath() string {
	return filepath.Join(p.RuntimeRoot, "bin", "icode-runtime-launcher")
}
func (p Paths) DowngradeFile() string { return filepath.Join(p.ProfileDir, "downgrade.json") }
