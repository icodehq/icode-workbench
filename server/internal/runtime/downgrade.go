package runtime

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// DowngradeCheck is the response returned by runtime.downgrade-check.
type DowngradeCheck struct {
	Allowed                bool            `json:"allowed"`
	ArchitectureMinVersion string          `json:"architectureMinVersion"`
	TargetVersion          string          `json:"targetVersion"`
	Reason                 string          `json:"reason,omitempty"`
	LiveSessions           []ImpactSession `json:"liveSessions,omitempty"`
	Requires               []string        `json:"requires,omitempty"`
	RuntimeRunning         bool            `json:"runtimeRunning,omitempty"`
}

// CompareSemver compares dotted numeric versions; suffixes after '-' are
// ignored for ordering. Returns -1, 0, 1.
func CompareSemver(a, b string) int {
	parse := func(v string) []int {
		v = strings.TrimPrefix(strings.TrimSpace(v), "v")
		if i := strings.IndexAny(v, "-+"); i >= 0 {
			v = v[:i]
		}
		parts := strings.Split(v, ".")
		out := make([]int, 0, len(parts))
		for _, part := range parts {
			n, _ := strconv.Atoi(part)
			out = append(out, n)
		}
		return out
	}
	pa, pb := parse(a), parse(b)
	for i := 0; i < len(pa) || i < len(pb); i++ {
		av, bv := 0, 0
		if i < len(pa) {
			av = pa[i]
		}
		if i < len(pb) {
			bv = pb[i]
		}
		if av < bv {
			return -1
		}
		if av > bv {
			return 1
		}
	}
	return 0
}

// IsCrossArchitectureDowngrade reports whether target is below the continuity
// architecture floor.
func IsCrossArchitectureDowngrade(target string) bool {
	return strings.TrimSpace(target) != "" && CompareSemver(target, ArchitectureMinVersion) < 0
}

// LiveSessionsFromHostDB reads active session rows and pending chat requests
// for impact listings.
func LiveSessionsFromHostDB(hostData string) []ImpactSession {
	var out []ImpactSession
	dbPath := filepath.Join(hostData, "host.db")
	if _, err := os.Stat(dbPath); err != nil {
		return out
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return out
	}
	defer db.Close()
	rows, err := db.Query(`SELECT s.id, s.title, s.kind, COALESCE(s.harness,''), s.state,
		COALESCE(s.bot_id,''), COALESCE(s.group_id,'')
		FROM sessions s WHERE s.state IN ('starting','live') ORDER BY s.created_at`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var s ImpactSession
		if rows.Scan(&s.ID, &s.Title, &s.Kind, &s.Harness, &s.State, &s.BotID, &s.GroupID) != nil {
			continue
		}
		out = append(out, s)
	}
	// Annotate active turn/pending request state where available.
	for i := range out {
		var active string
		if err := db.QueryRow(`SELECT turn_id FROM chat_turns WHERE session_id = ? AND ended_at IS NULL LIMIT 1`, out[i].ID).Scan(&active); err == nil && active != "" {
			out[i].TurnActive = true
		}
		var pending string
		if err := db.QueryRow(`SELECT request_id FROM chat_requests WHERE session_id = ? AND state = 'pending' LIMIT 1`, out[i].ID).Scan(&pending); err == nil && pending != "" {
			out[i].PendingRequest = true
		}
	}
	return out
}

// DowngradeCheckFor evaluates whether a target version may be installed.
func DowngradeCheckFor(paths Paths, target string, runtimeRunning bool) DowngradeCheck {
	check := DowngradeCheck{
		Allowed:                true,
		ArchitectureMinVersion: ArchitectureMinVersion,
		TargetVersion:          target,
		RuntimeRunning:         runtimeRunning,
	}
	if !IsCrossArchitectureDowngrade(target) {
		check.Reason = "target is within the continuity architecture"
		return check
	}
	live := LiveSessionsFromHostDB(paths.HostDataDir)
	check.LiveSessions = live
	if len(live) > 0 {
		check.Allowed = false
		check.Reason = "active sessions must be stopped with Stop & Quit before downgrading"
	}
	check.Requires = []string{"stop-and-quit", "downgrade-prepare"}
	return check
}

// DowngradePrepare creates the pre-downgrade backup and restores the
// pre-continuity backup so the legacy app can open its expected schema.
// It requires the runtime to be stopped and no active sessions.
func DowngradePrepare(paths Paths, target, fromVersion string) (*DowngradeState, error) {
	if !IsCrossArchitectureDowngrade(target) {
		return nil, fmt.Errorf("runtime: target %s does not require downgrade-prepare", target)
	}
	live := LiveSessionsFromHostDB(paths.HostDataDir)
	if len(live) > 0 {
		return nil, fmt.Errorf("runtime: %d active session(s); run Stop & Quit first", len(live))
	}
	// Refuse when host/daemon/API records are still alive.
	if _, err := os.Stat(filepath.Join(paths.HostDataDir, "host.lock")); err == nil {
		if err := lockHeld(filepath.Join(paths.HostDataDir, "host.lock")); err != nil {
			return nil, errors.New("runtime: host is still running; run Stop & Quit first")
		}
	}
	if _, err := os.Stat(filepath.Join(paths.ProfileDir, "api.lock")); err == nil {
		if err := lockHeld(filepath.Join(paths.ProfileDir, "api.lock")); err != nil {
			return nil, errors.New("runtime: API is still running; run Stop & Quit first")
		}
	}
	continuity, err := ReadContinuity(paths)
	if err != nil {
		return nil, fmt.Errorf("runtime: continuity marker unavailable: %w", err)
	}
	preContinuity, err := preContinuityBackupPath(paths, continuity)
	if err != nil {
		return nil, err
	}
	now := NowUTC()
	backupDir := filepath.Join(paths.BackupDir(), "pre-downgrade-"+now.Format("20060102T150405Z"))
	if _, err := BackupProfileState(paths, backupDir, "pre-downgrade"); err != nil {
		return nil, fmt.Errorf("runtime: pre-downgrade backup: %w", err)
	}
	// Preserve continuity state inside the backup, then clear it so a later
	// re-upgrade runs the one-time migration and summary again.
	if data, err := os.ReadFile(paths.ContinuityFile()); err == nil {
		_ = WriteFileAtomic(filepath.Join(backupDir, "continuity.json"), data, 0o600)
	}
	if err := RestoreProfileState(paths, preContinuity); err != nil {
		return nil, fmt.Errorf("runtime: restore pre-continuity backup: %w", err)
	}
	_ = os.Remove(paths.ContinuityFile())
	manifest := DowngradeManifest{
		PreparedAt: now, FromVersion: fromVersion, ToVersion: target,
		BackupDir: backupDir, RestoredFrom: preContinuity,
		Files: map[string]string{},
	}
	if data, err := json.Marshal(manifest); err == nil {
		sum := sha256Bytes(data)
		manifest.ManifestSHA256 = sum
	}
	if err := WriteJSONAtomic(filepath.Join(backupDir, "downgrade-manifest.json"), manifest); err != nil {
		return nil, err
	}
	state := DowngradeState{
		PreparedAt: now, From: fromVersion, To: target, BackupDir: backupDir,
		RestoredFrom: preContinuity, ManifestSHA256: manifest.ManifestSHA256,
	}
	if err := WriteJSONAtomic(paths.DowngradeFile(), state); err != nil {
		return nil, err
	}
	return &state, nil
}

func sha256Bytes(data []byte) string {
	return fmt.Sprintf("%x", sha256Sum(data))
}

func lockHeld(path string) error {
	// Probe the advisory lock by opening the file and trying a non-blocking
	// flock through the lockfile package would create an import cycle only if
	// used here; using syscall on Unix is enough. On platforms where this is
	// unavailable the file presence check above already blocks prepare.
	return probeLock(path)
}

var _ = time.Now
