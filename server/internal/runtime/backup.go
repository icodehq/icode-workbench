package runtime

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// BackupSQLite creates a consistent point-in-time copy of a SQLite database.
func BackupSQLite(src, dst string) error {
	if _, err := os.Stat(src); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	db, err := sql.Open("sqlite", src)
	if err != nil {
		return err
	}
	// Flush WAL into the main database so a plain file copy is consistent.
	_, _ = db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	_ = db.Close()
	if err := CopyFile(src, dst, 0o600); err != nil {
		return err
	}
	if err := VerifySQLite(dst); err != nil {
		_ = os.Remove(dst)
		return fmt.Errorf("backup verification failed: %w", err)
	}
	return nil
}

// VerifySQLite runs an integrity_check on an existing database file.
func VerifySQLite(path string) error {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return err
	}
	defer db.Close()
	var result string
	if err := db.QueryRow("PRAGMA integrity_check").Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return fmt.Errorf("integrity_check: %s", result)
	}
	return nil
}

// RestoreSQLite atomically replaces dst with a backup copy.
func RestoreSQLite(backup, dst string) error {
	if err := VerifySQLite(dst); err != nil {
		_ = os.Remove(dst)
	}
	return CopyFile(backup, dst, 0o600)
}

type backupManifest struct {
	CreatedAt time.Time         `json:"createdAt"`
	Files     map[string]string `json:"files"`
	Reason    string            `json:"reason,omitempty"`
}

// BackupProfileState copies the host/API databases and identity material for
// continuity/downgrade. Logical names are stored flat in dst.
func BackupProfileState(paths Paths, dst, reason string) (*backupManifest, error) {
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return nil, err
	}
	manifest := &backupManifest{CreatedAt: NowUTC(), Files: map[string]string{}, Reason: reason}
	record := func(logical, src string, sqlite bool) error {
		info, err := os.Stat(src)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if info.IsDir() {
			return nil
		}
		target := filepath.Join(dst, logical)
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		if sqlite {
			if err := BackupSQLite(src, target); err != nil {
				return err
			}
		} else {
			if err := CopyFile(src, target, 0o600); err != nil {
				return err
			}
		}
		sum, err := FileSHA256(target)
		if err != nil {
			return err
		}
		manifest.Files[logical] = sum
		return nil
	}
	checks := []struct {
		logical string
		src     string
		sqlite  bool
	}{
		{"host.db", filepath.Join(paths.HostDataDir, "host.db"), true},
		{"host.json", filepath.Join(paths.HostDataDir, "host.json"), false},
		{"api.db", filepath.Join(paths.ProfileDir, "api.db"), true},
		{"admin.token", filepath.Join(paths.ProfileDir, "admin.token"), false},
		{"host-location.json", filepath.Join(paths.ProfileDir, "host-location.json"), false},
		{"tls/ca.pem", filepath.Join(paths.ProfileDir, "tls", "ca.pem"), false},
		{"tls/server.pem", filepath.Join(paths.ProfileDir, "tls", "server.pem"), false},
		{"tls/server-key.pem", filepath.Join(paths.ProfileDir, "tls", "server-key.pem"), false},
		{"runtime-endpoint.json", paths.EndpointFile(), false},
	}
	for _, check := range checks {
		if err := record(check.logical, check.src, check.sqlite); err != nil {
			return nil, fmt.Errorf("backup %s: %w", check.logical, err)
		}
	}
	if err := WriteJSONAtomic(filepath.Join(dst, "backup.json"), manifest); err != nil {
		return nil, err
	}
	return manifest, nil
}

// RestoreProfileState restores a BackupProfileState directory into profile.
func RestoreProfileState(paths Paths, src string) error {
	var manifest backupManifest
	if err := ReadJSON(filepath.Join(src, "backup.json"), &manifest); err != nil {
		return err
	}
	restore := func(logical, dst string, sqlite bool) error {
		file := filepath.Join(src, logical)
		if _, err := os.Stat(file); errors.Is(err, os.ErrNotExist) {
			return nil
		}
		sum, err := FileSHA256(file)
		if err != nil {
			return err
		}
		if want := manifest.Files[logical]; want != "" && want != sum {
			return fmt.Errorf("backup checksum mismatch for %s", logical)
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
			return err
		}
		if sqlite {
			_ = os.Remove(dst + "-wal")
			_ = os.Remove(dst + "-shm")
			return RestoreSQLite(file, dst)
		}
		return CopyFile(file, dst, 0o600)
	}
	if err := restore("host.db", filepath.Join(paths.HostDataDir, "host.db"), true); err != nil {
		return err
	}
	if err := restore("host.json", filepath.Join(paths.HostDataDir, "host.json"), false); err != nil {
		return err
	}
	if err := restore("api.db", filepath.Join(paths.ProfileDir, "api.db"), true); err != nil {
		return err
	}
	if err := restore("admin.token", filepath.Join(paths.ProfileDir, "admin.token"), false); err != nil {
		return err
	}
	if err := restore("host-location.json", filepath.Join(paths.ProfileDir, "host-location.json"), false); err != nil {
		return err
	}
	for _, logical := range []string{"tls/ca.pem", "tls/server.pem", "tls/server-key.pem"} {
		if err := restore(logical, filepath.Join(paths.ProfileDir, filepath.FromSlash(logical)), false); err != nil {
			return err
		}
	}
	if err := restore("runtime-endpoint.json", paths.EndpointFile(), false); err != nil {
		return err
	}
	return nil
}

func manifestHash(path string) (string, error) {
	data, err := json.Marshal(path)
	if err != nil {
		return "", err
	}
	_ = data
	sum, err := FileSHA256(path)
	if err != nil {
		return "", err
	}
	return sum, nil
}
