package runtime

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func writePayload(t *testing.T, dir, version string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data := []byte("#!/bin/sh\necho " + version + "\n")
	if err := os.WriteFile(filepath.Join(dir, "tool"), data, 0o755); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	manifest := Manifest{
		Version: version, APIVersion: version, HostVersion: version, DaemonVersion: version,
		APIProtocol: ProtocolRange{Min: 2, Max: 3}, HostProtocol: ProtocolRange{Min: 2, Max: 3},
		DaemonProtocol: ProtocolRange{Min: 1, Max: 1},
		Components:     map[string]Component{"tool": {Path: "tool", SHA256: hex.EncodeToString(sum[:])}},
	}
	raw, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestStageSlotsGCAndRollback(t *testing.T) {
	paths := Paths{ProfileDir: t.TempDir(), RuntimeRoot: t.TempDir()}
	for _, v := range []string{"0.105.0", "0.106.0", "0.107.0"} {
		payload := filepath.Join(t.TempDir(), "payload-"+v)
		writePayload(t, payload, v)
		manifest, err := StagePayload(payload, paths)
		if err != nil {
			t.Fatalf("stage %s: %v", v, err)
		}
		if manifest.Version != v {
			t.Fatalf("manifest version = %q", manifest.Version)
		}
		binary, err := paths.ResolveComponentBinary(v, "tool")
		if err != nil || binary == "" {
			t.Fatalf("resolve %s: %v", v, err)
		}
	}
	// StagePayload is idempotent for identical manifests.
	payload := filepath.Join(t.TempDir(), "payload-again")
	writePayload(t, payload, "0.105.0")
	if _, err := StagePayload(payload, paths); err != nil {
		t.Fatalf("idempotent stage: %v", err)
	}
	if _, err := paths.SetCurrentVersion("0.105.0"); err != nil {
		t.Fatal(err)
	}
	if _, err := paths.SetCurrentVersion("0.106.0"); err != nil {
		t.Fatal(err)
	}
	prev, err := paths.PreviousCurrent()
	if err != nil || prev.SupervisorVersion != "0.105.0" {
		t.Fatalf("previous = %+v err=%v", prev, err)
	}
	// Pin 0.105.0 so GC keeps it along with current 0.106.0.
	if err := paths.PinProcess(ProcessRecord{Role: "test", Version: "0.105.0", PID: os.Getpid(), StartedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	removed, err := paths.GC()
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 1 || removed[0] != "0.107.0" {
		t.Fatalf("removed = %v", removed)
	}
	if _, err := os.Stat(paths.VersionDir("0.106.0")); err != nil {
		t.Fatalf("current version removed: %v", err)
	}
	if _, err := os.Stat(paths.VersionDir("0.105.0")); err != nil {
		t.Fatalf("pinned version removed: %v", err)
	}
	rolled, err := paths.RollbackCurrent()
	if err != nil || rolled.SupervisorVersion != "0.105.0" {
		t.Fatalf("rollback = %+v err=%v", rolled, err)
	}
}

func TestStageRejectsTamperedAndTraversal(t *testing.T) {
	paths := Paths{ProfileDir: t.TempDir(), RuntimeRoot: t.TempDir()}
	payload := filepath.Join(t.TempDir(), "payload")
	writePayload(t, payload, "0.105.0")
	if err := os.WriteFile(filepath.Join(payload, "tool"), []byte("tampered"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := StagePayload(payload, paths); err == nil {
		t.Fatal("tampered payload accepted")
	}
	var manifest Manifest
	if err := ReadJSON(filepath.Join(payload, "manifest.json"), &manifest); err != nil {
		t.Fatal(err)
	}
	manifest.Components["tool"] = Component{Path: "../escape", SHA256: manifest.Components["tool"].SHA256}
	WriteJSONAtomic(filepath.Join(payload, "manifest.json"), manifest)
	if _, err := StagePayload(payload, paths); err == nil {
		t.Fatal("path traversal accepted")
	}
}

func TestLocalTLSAndEndpoint(t *testing.T) {
	paths := Paths{ProfileDir: t.TempDir(), RuntimeRoot: t.TempDir()}
	certs, fp, err := EnsureLocalTLS(paths.ProfileDir)
	if err != nil || fp == "" {
		t.Fatalf("tls: %v fp=%q", err, fp)
	}
	if _, err := os.Stat(certs.CA); err != nil {
		t.Fatal(err)
	}
	port, err := AllocateAPIPort(paths, 0)
	if err != nil || port == 0 {
		t.Fatalf("port: %v %d", err, port)
	}
	if err := WriteEndpoint(paths, Endpoint{Version: "1", APIURL: APIURLFromPort(port), CAPath: certs.CA, CertFingerprint: fp, APIPID: os.Getpid()}); err != nil {
		t.Fatal(err)
	}
	ep, err := ReadEndpoint(paths)
	if err != nil || ep.APIURL != APIURLFromPort(port) {
		t.Fatalf("endpoint = %+v err=%v", ep, err)
	}
	if ep.APIURL[:8] != "https://" {
		t.Fatalf("endpoint is not TLS: %s", ep.APIURL)
	}
}

func TestContinuityLegacyBackupSummaryAndAck(t *testing.T) {
	root := t.TempDir()
	paths := Paths{ProfileDir: root, RuntimeRoot: filepath.Join(root, "runtime"), HostDataDir: root}
	db, err := sql.Open("sqlite", filepath.Join(root, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, kind TEXT, bot_id TEXT, group_id TEXT, state TEXT, error_code TEXT)`,
		`CREATE TABLE chat_sessions (session_id TEXT PRIMARY KEY, provider_handle TEXT)`,
		`INSERT INTO sessions VALUES ('ses_live','Live terminal','terminal','','','live','')`,
		`INSERT INTO sessions VALUES ('ses_chat','Bot chat','chat','bot_1','grp_1','live','')`,
		`INSERT INTO chat_sessions VALUES ('ses_chat','handle-1')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	_ = db.Close()
	state, err := EnsureContinuity(paths, "0.104.0", "0.105.0")
	if err != nil {
		t.Fatal(err)
	}
	if state.FromVersion != "0.104.0" || state.ToVersion != "0.105.0" {
		t.Fatalf("state = %+v", state)
	}
	if state.Impacted.Total != 2 || state.Impacted.Terminals != 1 || state.Impacted.Chats != 1 ||
		state.Impacted.BotChats != 1 || state.Impacted.GroupSeats != 1 || state.Impacted.ResumableChats != 1 {
		t.Fatalf("impacted = %+v", state.Impacted)
	}
	if state.PreContinuityBackup == "" {
		t.Fatal("missing pre-continuity backup")
	}
	backup := filepath.Join(root, state.PreContinuityBackup)
	if _, err := os.Stat(filepath.Join(backup, "host.db")); err != nil {
		t.Fatalf("backup db: %v", err)
	}
	if !NeedsFirstBootSummary(state) {
		t.Fatal("first-boot summary should be needed")
	}
	// Idempotent marker.
	again, err := EnsureContinuity(paths, "0.104.0", "0.105.0")
	if err != nil || again.MigrationID != state.MigrationID {
		t.Fatalf("second ensure = %+v err=%v", again, err)
	}
	shown, err := MarkContinuitySummaryShown(paths)
	if err != nil || shown.SummaryShownAt == nil {
		t.Fatalf("shown = %+v err=%v", shown, err)
	}
	acked, err := AcknowledgeContinuity(paths)
	if err != nil || acked.AcknowledgedAt == nil {
		t.Fatalf("acked = %+v err=%v", acked, err)
	}
	if NeedsFirstBootSummary(acked) {
		t.Fatal("summary still needed after ack")
	}
	// Fresh profiles do not show the summary.
	fresh := Paths{ProfileDir: t.TempDir(), RuntimeRoot: t.TempDir(), HostDataDir: t.TempDir()}
	freshState, err := EnsureContinuity(fresh, "0.104.0", "0.105.0")
	if err != nil || freshState.FromVersion != "fresh" || NeedsFirstBootSummary(freshState) {
		t.Fatalf("fresh = %+v err=%v", freshState, err)
	}
}

func TestDowngradeGuardAndPrepare(t *testing.T) {
	root := t.TempDir()
	paths := Paths{ProfileDir: root, RuntimeRoot: filepath.Join(root, "runtime"), HostDataDir: root}
	// Prepare a legacy host.db so pre-continuity backup exists.
	db, err := sql.Open("sqlite", filepath.Join(root, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, kind TEXT, harness TEXT, created_at TEXT, bot_id TEXT, group_id TEXT, state TEXT, error_code TEXT)`,
		`CREATE TABLE chat_sessions (session_id TEXT PRIMARY KEY, provider_handle TEXT)`,
		`CREATE TABLE chat_turns (turn_id TEXT, session_id TEXT, ended_at INTEGER)`,
		`CREATE TABLE chat_requests (request_id TEXT, session_id TEXT, state TEXT)`,
		`INSERT INTO sessions VALUES ('ses_live','Live','terminal','shell','2026-01-01T00:00:00Z','','','live','')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	_ = db.Close()
	if _, err := EnsureContinuity(paths, "0.104.0", "0.105.0"); err != nil {
		t.Fatal(err)
	}
	within := DowngradeCheckFor(paths, "0.105.1", false)
	if !within.Allowed || within.Requires != nil {
		t.Fatalf("within architecture check = %+v", within)
	}
	check := DowngradeCheckFor(paths, "0.102.0", false)
	if check.Allowed {
		t.Fatalf("downgrade allowed with live session: %+v", check)
	}
	if len(check.LiveSessions) != 1 || check.LiveSessions[0].ID != "ses_live" {
		t.Fatalf("live sessions = %+v", check.LiveSessions)
	}
	// Official v0.104.0 predates continuity; it is a cross-architecture
	// downgrade and must require Stop & Quit + downgrade-prepare.
	official104 := DowngradeCheckFor(paths, "0.104.0", false)
	if official104.Allowed || official104.ArchitectureMinVersion != "0.105.0" {
		t.Fatalf("official v0.104.0 check = %+v", official104)
	}
	hasStopQuit, hasPrepare := false, false
	for _, requirement := range official104.Requires {
		if requirement == "stop-and-quit" {
			hasStopQuit = true
		}
		if requirement == "downgrade-prepare" {
			hasPrepare = true
		}
	}
	if !hasStopQuit || !hasPrepare || len(official104.LiveSessions) != 1 {
		t.Fatalf("official v0.104.0 requirements = %+v", official104)
	}
	if _, err := DowngradePrepare(paths, "0.102.0", "0.105.0"); err == nil {
		t.Fatal("downgrade-prepare succeeded with live session")
	}
	// Mark live session stopped and prepare.
	db, _ = sql.Open("sqlite", filepath.Join(root, "host.db"))
	if _, err := db.Exec(`UPDATE sessions SET state='exited' WHERE id='ses_live'`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	state, err := DowngradePrepare(paths, "0.102.0", "0.105.0")
	if err != nil {
		t.Fatalf("downgrade-prepare: %v", err)
	}
	if state.To != "0.102.0" || state.ManifestSHA256 == "" {
		t.Fatalf("state = %+v", state)
	}
	if _, err := os.Stat(paths.DowngradeFile()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(paths.ContinuityFile()); !os.IsNotExist(err) {
		t.Fatalf("continuity marker should be removed after downgrade-prepare: %v", err)
	}
	if _, err := os.Stat(filepath.Join(state.BackupDir, "continuity.json")); err != nil {
		t.Fatalf("backup continuity marker: %v", err)
	}
	// The restored pre-continuity database is valid again.
	db, err = sql.Open("sqlite", filepath.Join(root, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sessions`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("restored sessions = %d err=%v", count, err)
	}
	_ = db.Close()
}

func TestLoginStartDefaultsOffAndToggles(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	paths := Paths{ProfileDir: filepath.Join(home, "profile"), RuntimeRoot: filepath.Join(home, "runtime")}
	launcher := filepath.Join(paths.RuntimeRoot, "bin", "icode-runtime-launcher")
	if err := os.MkdirAll(filepath.Dir(launcher), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(launcher, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if ReadLoginStartSetting(paths).LoginStart {
		t.Fatal("login start must default off")
	}
	if !strings.HasSuffix(LoginStartArtifact(paths, launcher).Command[0], "icode-runtime-launcher") {
		t.Fatalf("artifact = %+v", LoginStartArtifact(paths, launcher))
	}
	artifact, err := SetLoginStart(paths, true, launcher)
	if err != nil {
		t.Fatalf("enable login start: %v", err)
	}
	if !ReadLoginStartSetting(paths).LoginStart || artifact.Label != "dev.icode.runtime" {
		t.Fatalf("artifact = %+v setting=%+v", artifact, ReadLoginStartSetting(paths))
	}
	if !LoginStartInstalled(paths, launcher) {
		t.Fatal("login start artifact not detected")
	}
	if _, err := SetLoginStart(paths, false, launcher); err != nil {
		t.Fatal(err)
	}
	if ReadLoginStartSetting(paths).LoginStart || LoginStartInstalled(paths, launcher) {
		t.Fatal("login start still enabled after disable")
	}
}

func TestCompareSemver(t *testing.T) {
	if CompareSemver("0.104.0", "0.105.0") >= 0 {
		t.Fatal("compare failed")
	}
	if CompareSemver("v0.104.0-beta.1", "0.104.0") != 0 {
		t.Fatal("prerelease compare failed")
	}
	if !IsCrossArchitectureDowngrade("0.104.0") || IsCrossArchitectureDowngrade("0.105.0") {
		t.Fatal("architecture floor check failed")
	}
}
