package runtime

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

func randomID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

// ReadContinuity returns the persisted marker or os.ErrNotExist.
func ReadContinuity(paths Paths) (*ContinuityState, error) {
	return ReadContinuityFile(paths.ContinuityFile())
}

// ReadContinuityFile reads a continuity marker from an explicit path.
func ReadContinuityFile(path string) (*ContinuityState, error) {
	var state ContinuityState
	if err := ReadJSON(path, &state); err != nil {
		return nil, err
	}
	return &state, nil
}

// EnsureContinuity writes the one-time continuity marker and, for an old
// profile, a pre-continuity backup and structured impacted-session summary.
// It is idempotent and must run before the first API/host schema migration.
func EnsureContinuity(paths Paths, fromVersion, toVersion string) (*ContinuityState, error) {
	if state, err := ReadContinuity(paths); err == nil {
		return state, nil
	}
	if fromVersion == "" {
		fromVersion = "0.103.0"
	}
	if toVersion == "" {
		toVersion = "dev"
	}
	legacyDB := filepath.Join(paths.HostDataDir, "host.db")
	_, legacyErr := os.Stat(legacyDB)
	hasLegacy := legacyErr == nil
	if !hasLegacy {
		// Fresh profile: still write the marker so a later downgrade/upgrade
		// never mistakes this profile for a pre-continuity installation.
		if _, err := os.Stat(filepath.Join(paths.ProfileDir, "api.db")); err == nil {
			hasLegacy = true
		}
	}
	state := ContinuityState{
		Schema:       1,
		Architecture: ArchitectureVersion,
		FirstBootAt:  NowUTC(),
		FromVersion:  fromVersion,
		ToVersion:    toVersion,
		MigrationID:  randomID("mig_"),
	}
	if hasLegacy {
		impacted := inspectLegacySessions(legacyDB)
		state.FromVersion = fromVersion
		state.Impacted = impacted
		backupDir := filepath.Join(paths.BackupDir(), "pre-continuity-"+state.FirstBootAt.Format("20060102T150405Z"))
		if _, err := BackupProfileState(paths, backupDir, "pre-continuity"); err != nil {
			return nil, fmt.Errorf("runtime: pre-continuity backup: %w", err)
		}
		state.PreContinuityBackup = relativeToProfile(paths, backupDir)
	} else {
		state.FromVersion = "fresh"
	}
	if err := WriteJSONAtomic(paths.ContinuityFile(), state); err != nil {
		return nil, err
	}
	return &state, nil
}

func relativeToProfile(paths Paths, dir string) string {
	if rel, err := filepath.Rel(paths.ProfileDir, dir); err == nil && rel != "" && rel != "." {
		return rel
	}
	return dir
}

func inspectLegacySessions(dbPath string) ContinuityImpacted {
	var impacted ContinuityImpacted
	if _, err := os.Stat(dbPath); err != nil {
		return impacted
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return impacted
	}
	defer db.Close()
	rows, err := db.Query(`SELECT s.id, s.title, s.kind, COALESCE(s.bot_id,''), COALESCE(s.group_id,''), s.state,
		COALESCE(s.error_code,''), COALESCE(c.provider_handle,'')
		FROM sessions s LEFT JOIN chat_sessions c ON c.session_id = s.id
		WHERE s.state IN ('starting','live') OR s.error_code = 'host_restarted'`)
	if err != nil {
		return impacted
	}
	defer rows.Close()
	for rows.Next() {
		var id, title, kind, botID, groupID, state, errorCode, providerHandle string
		if rows.Scan(&id, &title, &kind, &botID, &groupID, &state, &errorCode, &providerHandle) != nil {
			continue
		}
		impacted.Total++
		if kind == "chat" {
			impacted.Chats++
			if botID != "" {
				impacted.BotChats++
			}
			if groupID != "" {
				impacted.GroupSeats++
			}
			if providerHandle != "" {
				impacted.ResumableChats++
			}
		} else {
			impacted.Terminals++
		}
		impacted.Sessions = append(impacted.Sessions, ContinuitySession{ID: id, Title: title, Kind: kind, State: state})
	}
	return impacted
}

// MarkContinuitySummaryShown records when the first-boot summary was shown.
func MarkContinuitySummaryShown(paths Paths) (*ContinuityState, error) {
	return MarkContinuitySummaryShownFile(paths.ContinuityFile())
}

// MarkContinuitySummaryShownFile marks the first-boot summary shown.
func MarkContinuitySummaryShownFile(file string) (*ContinuityState, error) {
	state, err := ReadContinuityFile(file)
	if err != nil {
		return nil, err
	}
	if state.SummaryShownAt == nil {
		now := NowUTC()
		state.SummaryShownAt = &now
		if err := WriteJSONAtomic(file, state); err != nil {
			return nil, err
		}
	}
	return state, nil
}

// AcknowledgeContinuity records the user's acknowledgement.
func AcknowledgeContinuity(paths Paths) (*ContinuityState, error) {
	return AcknowledgeContinuityFile(paths.ContinuityFile())
}

// AcknowledgeContinuityFile marks the first-boot summary acknowledged.
func AcknowledgeContinuityFile(file string) (*ContinuityState, error) {
	state, err := ReadContinuityFile(file)
	if err != nil {
		return nil, err
	}
	if state.AcknowledgedAt == nil {
		now := NowUTC()
		state.AcknowledgedAt = &now
		if state.SummaryShownAt == nil {
			state.SummaryShownAt = &now
		}
		if err := WriteJSONAtomic(file, state); err != nil {
			return nil, err
		}
	}
	return state, nil
}

// NeedsFirstBootSummary reports whether the UI should display the one-time
// summary. Fresh installs without a legacy profile do not show it.
func NeedsFirstBootSummary(state *ContinuityState) bool {
	if state == nil || state.AcknowledgedAt != nil {
		return false
	}
	if state.FromVersion == "fresh" {
		return false
	}
	return true
}

func preContinuityBackupPath(paths Paths, state *ContinuityState) (string, error) {
	if state == nil || state.PreContinuityBackup == "" {
		return "", errors.New("pre-continuity backup is missing")
	}
	backup := state.PreContinuityBackup
	if !filepath.IsAbs(backup) {
		backup = filepath.Join(paths.ProfileDir, backup)
	}
	if _, err := os.Stat(filepath.Join(backup, "backup.json")); err != nil {
		return "", fmt.Errorf("pre-continuity backup invalid: %w", err)
	}
	return backup, nil
}

var _ = time.Now
