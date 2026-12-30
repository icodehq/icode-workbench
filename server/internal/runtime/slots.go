package runtime

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// StagePayload validates and atomically installs a runtime payload into
// <runtimeRoot>/versions/<version>. The payload directory must contain a
// manifest.json whose component hashes match the files on disk.
func StagePayload(payloadDir string, paths Paths) (*Manifest, error) {
	payloadDir = filepath.Clean(payloadDir)
	manifestPath := filepath.Join(payloadDir, "manifest.json")
	var manifest Manifest
	if err := ReadJSON(manifestPath, &manifest); err != nil {
		return nil, fmt.Errorf("runtime: read manifest: %w", err)
	}
	if strings.TrimSpace(manifest.Version) == "" {
		return nil, errors.New("runtime: manifest version is required")
	}
	if strings.ContainsAny(manifest.Version, `/\..`) && strings.Contains(manifest.Version, "..") {
		return nil, errors.New("runtime: invalid version")
	}
	if len(manifest.Components) == 0 {
		return nil, errors.New("runtime: manifest has no components")
	}
	for name, component := range manifest.Components {
		target, err := SafeJoin(payloadDir, component.Path)
		if err != nil {
			return nil, fmt.Errorf("runtime: component %s: %w", name, err)
		}
		info, err := os.Lstat(target)
		if err != nil {
			return nil, fmt.Errorf("runtime: component %s: %w", name, err)
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("runtime: component %s is not a regular file", name)
		}
		sum, err := FileSHA256(target)
		if err != nil {
			return nil, fmt.Errorf("runtime: component %s: %w", name, err)
		}
		if !strings.EqualFold(sum, component.SHA256) {
			return nil, fmt.Errorf("runtime: component %s sha256 mismatch", name)
		}
	}
	if err := VerifyPlatformSignature(payloadDir, manifest); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(paths.VersionsDir(), 0o700); err != nil {
		return nil, err
	}
	dst := paths.VersionDir(manifest.Version)
	if existing, err := ReadJSONManifest(dst); err == nil {
		if existing.Version == manifest.Version && manifestsEqual(*existing, manifest) {
			return existing, nil
		}
		return nil, fmt.Errorf("runtime: version %s already staged with different manifest", manifest.Version)
	}
	stageDir := filepath.Join(paths.VersionsDir(), ".staging-"+sanitizeVersion(manifest.Version)+"-"+randomSuffix())
	if err := os.MkdirAll(stageDir, 0o700); err != nil {
		return nil, err
	}
	defer os.RemoveAll(stageDir)
	for name, component := range manifest.Components {
		src, err := SafeJoin(payloadDir, component.Path)
		if err != nil {
			return nil, err
		}
		dstFile, err := SafeJoin(stageDir, component.Path)
		if err != nil {
			return nil, err
		}
		info, err := os.Stat(src)
		if err != nil {
			return nil, err
		}
		if err := CopyFile(src, dstFile, info.Mode().Perm()); err != nil {
			return nil, fmt.Errorf("runtime: stage %s: %w", name, err)
		}
	}
	manifestCopy, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := WriteFileAtomic(filepath.Join(stageDir, "manifest.json"), append(manifestCopy, '\n'), 0o600); err != nil {
		return nil, err
	}
	if err := os.Rename(stageDir, dst); err != nil {
		if _, statErr := os.Stat(dst); statErr == nil {
			if existing, readErr := ReadJSONManifest(dst); readErr == nil && manifestsEqual(*existing, manifest) {
				return existing, nil
			}
		}
		return nil, fmt.Errorf("runtime: install version slot: %w", err)
	}
	_ = os.Chmod(dst, 0o700)
	if err := addAvailable(paths, &manifest); err != nil {
		return nil, err
	}
	return &manifest, nil
}

func manifestsEqual(a, b Manifest) bool {
	if a.Version != b.Version || len(a.Components) != len(b.Components) {
		return false
	}
	for name, comp := range a.Components {
		other, ok := b.Components[name]
		if !ok || other.Path != comp.Path || !strings.EqualFold(other.SHA256, comp.SHA256) {
			return false
		}
	}
	return true
}

func sanitizeVersion(v string) string {
	v = strings.TrimSpace(v)
	v = strings.ReplaceAll(v, string(filepath.Separator), "_")
	v = strings.ReplaceAll(v, "/", "_")
	v = strings.ReplaceAll(v, "..", "_")
	if v == "" {
		v = "unknown"
	}
	return v
}

func ReadJSONManifest(versionDir string) (*Manifest, error) {
	var manifest Manifest
	if err := ReadJSON(filepath.Join(versionDir, "manifest.json"), &manifest); err != nil {
		return nil, err
	}
	return &manifest, nil
}

func (p Paths) Manifest(version string) (*Manifest, error) {
	return ReadJSONManifest(p.VersionDir(version))
}

func (p Paths) ComponentPath(version, name string) (string, error) {
	manifest, err := p.Manifest(version)
	if err != nil {
		return "", err
	}
	component, ok := manifest.Components[name]
	if !ok {
		return "", fmt.Errorf("runtime: component %s missing from version %s", name, version)
	}
	return SafeJoin(p.VersionDir(version), component.Path)
}

func addAvailable(p Paths, manifest *Manifest) error {
	available := map[string]Manifest{}
	_ = ReadJSON(p.AvailableFile(), &available)
	available[manifest.Version] = *manifest
	return WriteJSONAtomic(p.AvailableFile(), available)
}

func (p Paths) Available() (map[string]Manifest, error) {
	available := map[string]Manifest{}
	if err := ReadJSON(p.AvailableFile(), &available); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			// Fall back to scanning version directories.
			entries, _ := os.ReadDir(p.VersionsDir())
			for _, entry := range entries {
				if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
					continue
				}
				if manifest, err := ReadJSONManifest(filepath.Join(p.VersionsDir(), entry.Name())); err == nil {
					available[manifest.Version] = *manifest
				}
			}
			return available, nil
		}
		return nil, err
	}
	return available, nil
}

func (p Paths) ReadCurrent() (*Current, error) {
	var current Current
	if err := ReadJSON(p.CurrentFile(), &current); err != nil {
		return nil, err
	}
	return &current, nil
}

func (p Paths) WriteCurrent(current Current) error {
	current.UpdatedAt = NowUTC()
	return WriteJSONAtomic(p.CurrentFile(), current)
}

func (p Paths) previousFile() string { return filepath.Join(p.StateDir(), "previous.json") }

// SetCurrentVersion records the previous current (for rollback) and advances
// current.json to the staged version's components.
func (p Paths) SetCurrentVersion(version string) (*Current, error) {
	manifest, err := p.Manifest(version)
	if err != nil {
		return nil, err
	}
	if old, err := p.ReadCurrent(); err == nil && old != nil && (old.APIVersion != "" || old.HostVersion != "") {
		_ = WriteJSONAtomic(p.previousFile(), old)
	}
	apiVersion := manifest.APIVersion
	if apiVersion == "" {
		apiVersion = version
	}
	hostVersion := manifest.HostVersion
	if hostVersion == "" {
		hostVersion = version
	}
	daemonVersion := manifest.DaemonVersion
	if daemonVersion == "" {
		daemonVersion = version
	}
	supervisor := manifest.Version
	current := Current{
		APIVersion: apiVersion, HostVersion: hostVersion,
		DaemonVersion: daemonVersion, SupervisorVersion: supervisor, UpdatedAt: NowUTC(),
	}
	if err := p.WriteCurrent(current); err != nil {
		return nil, err
	}
	return &current, nil
}

func (p Paths) PreviousCurrent() (*Current, error) {
	var current Current
	if err := ReadJSON(p.previousFile(), &current); err != nil {
		return nil, err
	}
	return &current, nil
}

// GC removes version directories that are not current, previous, available
// previous or pinned. Running processes keep their version pinned.
func (p Paths) GC(keepExtra ...string) ([]string, error) {
	available, _ := p.Available()
	keep := map[string]bool{}
	if current, err := p.ReadCurrent(); err == nil {
		keep[current.APIVersion] = true
		keep[current.HostVersion] = true
		keep[current.DaemonVersion] = true
		keep[current.SupervisorVersion] = true
		// Manifest directory is keyed by manifest version; mark current
		// supervisor and any manifest whose components are current.
		for version, manifest := range available {
			if manifest.APIVersion == current.APIVersion && manifest.HostVersion == current.HostVersion && manifest.DaemonVersion == current.DaemonVersion {
				keep[version] = true
			}
		}
	}
	if prev, err := p.PreviousCurrent(); err == nil {
		keep[prev.APIVersion] = true
		keep[prev.HostVersion] = true
		keep[prev.DaemonVersion] = true
		keep[prev.SupervisorVersion] = true
	}
	if pins, err := p.LoadPins(); err == nil {
		for _, pin := range pins {
			keep[pin.Version] = true
		}
	}
	for _, v := range keepExtra {
		keep[v] = true
	}
	entries, err := os.ReadDir(p.VersionsDir())
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var removed []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || keep[name] {
			continue
		}
		dir := filepath.Join(p.VersionsDir(), name)
		if manifest, err := ReadJSONManifest(dir); err == nil {
			if keep[manifest.Version] || keep[manifest.APIVersion] || keep[manifest.HostVersion] || keep[manifest.DaemonVersion] {
				continue
			}
		}
		if err := os.RemoveAll(dir); err == nil {
			removed = append(removed, name)
			delete(available, name)
		}
	}
	_ = WriteJSONAtomic(p.AvailableFile(), available)
	sort.Strings(removed)
	return removed, nil
}

// RollbackCurrent switches current back to the previous version.
func (p Paths) RollbackCurrent() (*Current, error) {
	prev, err := p.PreviousCurrent()
	if err != nil {
		return nil, fmt.Errorf("runtime: no previous version: %w", err)
	}
	if err := p.WriteCurrent(*prev); err != nil {
		return nil, err
	}
	return prev, nil
}

// PinForProcess records a pin and process registry entry for a process.
func (p Paths) PinForProcess(rec ProcessRecord) error {
	if rec.ProcessStart == "" {
		if start, err := ProcessStartTime(rec.PID); err == nil {
			rec.ProcessStart = start
		}
	}
	if err := p.SaveProcess(rec); err != nil {
		return err
	}
	return p.PinProcess(rec)
}

func (p Paths) ResolveComponentBinary(version, component string) (string, error) {
	path, err := p.ComponentPath(version, component)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("runtime: %s is not a regular file", component)
	}
	return path, nil
}

func randomSuffix() string {
	return fmt.Sprintf("%d-%d", time.Now().UnixNano(), os.Getpid())
}
