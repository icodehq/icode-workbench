package host

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const identityVersion = 1

// ErrNotEnrolled means the host has no host.json.
var ErrNotEnrolled = errors.New("host: not enrolled; run `icodelet enroll` first")

// Identity is the host-local enrollment record.
type Identity struct {
	Version    int       `json:"version"`
	APIURL     string    `json:"apiUrl"`
	HostID     string    `json:"hostId"`
	HostToken  string    `json:"hostToken"`
	Name       string    `json:"name"`
	CAFile     string    `json:"caFile,omitempty"`
	EnrolledAt time.Time `json:"enrolledAt"`
}

// DefaultDataDir returns the legacy iCode profile directory for the host
// agent. It matches the old Electron app's userData root so an in-place
// upgrade reuses the existing profile instead of creating a new one.
func DefaultDataDir() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "iCode"), nil
}

func identityPath(dataDir string) string {
	return filepath.Join(dataDir, "host.json")
}

// LoadIdentity reads and validates host.json.
func LoadIdentity(dataDir string) (Identity, error) {
	if !filepath.IsAbs(dataDir) {
		return Identity{}, fmt.Errorf("host: data dir must be absolute")
	}
	path := identityPath(dataDir)
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return Identity{}, ErrNotEnrolled
	}
	if err != nil {
		return Identity{}, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return Identity{}, fmt.Errorf("host: %s must be a regular file", path)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return Identity{}, fmt.Errorf("host: %s must not be group/other accessible", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return Identity{}, err
	}
	var identity Identity
	if err := json.Unmarshal(data, &identity); err != nil {
		return Identity{}, fmt.Errorf("host: invalid %s: %w", path, err)
	}
	if identity.Version != identityVersion {
		return Identity{}, fmt.Errorf("host: unsupported identity version %d", identity.Version)
	}
	if strings.TrimSpace(identity.APIURL) == "" || strings.TrimSpace(identity.HostID) == "" || identity.HostToken == "" {
		return Identity{}, fmt.Errorf("host: %s is incomplete", path)
	}
	return identity, nil
}

// SaveIdentity writes host.json atomically with 0600.
func SaveIdentity(dataDir string, identity Identity) error {
	if !filepath.IsAbs(dataDir) {
		return fmt.Errorf("host: data dir must be absolute")
	}
	identity.Version = identityVersion
	if identity.EnrolledAt.IsZero() {
		identity.EnrolledAt = time.Now().UTC()
	}
	data, err := json.MarshalIndent(identity, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	path := identityPath(dataDir)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
