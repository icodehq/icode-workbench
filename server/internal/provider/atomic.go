package provider

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

var errTooLarge = errors.New("provider: seed file exceeds size limit")

const (
	maxSeedFileBytes = 8 << 20
	maxCopyEntries   = 2048
	maxCopyBytes     = 64 << 20
	maxCopyDepth     = 8
)

func writeFileAtomic(path string, data []byte, mode fs.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".icode-write-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := replaceFile(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func replaceFile(tmp, dst string) error {
	var err error
	attempts := 1
	if runtime.GOOS == "windows" {
		attempts = 4
	}
	for attempt := 0; attempt < attempts; attempt++ {
		err = os.Rename(tmp, dst)
		if err == nil {
			return nil
		}
		if attempt+1 < attempts {
			time.Sleep(time.Duration(10*(attempt+1)) * time.Millisecond)
		}
	}
	return err
}

func copyFileAtomic(dst, src string, mode fs.FileMode, maxBytes int64) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	info, err := in.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("provider: seed source is not a regular file")
	}
	if info.Size() > maxBytes {
		return errTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(in, maxBytes+1))
	if err != nil {
		return err
	}
	if int64(len(data)) > maxBytes {
		return errTooLarge
	}
	return writeFileAtomic(dst, data, mode)
}

type copyStats struct {
	entries int
	bytes   int64
}

func copyDirBounded(dst, src string) error {
	return copyDirRec(dst, src, 0, &copyStats{})
}

func copyDirRec(dst, src string, depth int, stats *copyStats) error {
	if depth > maxCopyDepth {
		return errors.New("provider: seed directory is too deep")
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return err
	}
	for _, entry := range entries {
		stats.entries++
		if stats.entries > maxCopyEntries {
			return errors.New("provider: seed directory has too many entries")
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		source := filepath.Join(src, entry.Name())
		target := filepath.Join(dst, entry.Name())
		switch {
		case info.Mode()&os.ModeSymlink != 0:
			continue
		case info.IsDir():
			if err := copyDirRec(target, source, depth+1, stats); err != nil {
				return err
			}
		case info.Mode().IsRegular():
			stats.bytes += info.Size()
			if stats.bytes > maxCopyBytes {
				return errors.New("provider: seed directory is too large")
			}
			if err := copyFileAtomic(target, source, 0o600, maxSeedFileBytes); err != nil {
				return err
			}
		}
	}
	return nil
}
