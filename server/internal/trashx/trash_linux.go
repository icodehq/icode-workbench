//go:build linux

package trashx

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// ErrDestinationExists lives in trash.go so every platform can use it.

const trashInfoHeader = "[Trash Info]\n"

func trashItem(ctx context.Context, item Item) (Entry, error) {
	if err := ctx.Err(); err != nil {
		return Entry{}, err
	}
	abs, err := filepath.Abs(item.AbsPath)
	if err != nil {
		return Entry{}, err
	}
	if _, err := os.Lstat(abs); err != nil {
		return Entry{}, err
	}
	root, err := chooseTrashRoot(abs)
	if err != nil {
		return Entry{}, err
	}
	filesDir := filepath.Join(root, "files")
	infoDir := filepath.Join(root, "info")
	if err := os.MkdirAll(filesDir, 0o700); err != nil {
		return Entry{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if err := os.MkdirAll(infoDir, 0o700); err != nil {
		return Entry{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}

	base := filepath.Base(abs)
	var name, infoPath, storedPath string
	for suffix := 1; suffix < 1000; suffix++ {
		name = base
		if suffix > 1 {
			name = base + "." + strconv.Itoa(suffix)
		}
		infoPath = filepath.Join(infoDir, name+".trashinfo")
		storedPath = filepath.Join(filesDir, name)
		if _, err := os.Lstat(infoPath); err == nil {
			continue
		}
		if _, err := os.Lstat(storedPath); err == nil {
			continue
		}
		break
	}

	info := trashInfoHeader +
		"Path=" + url.PathEscape(abs) + "\n" +
		"DeletionDate=" + time.Now().Format("2006-01-02T15:04:05") + "\n"
	file, err := os.OpenFile(infoPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return Entry{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if _, err := file.WriteString(info); err != nil {
		_ = file.Close()
		_ = os.Remove(infoPath)
		return Entry{}, err
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(infoPath)
		return Entry{}, err
	}
	if err := os.Rename(abs, storedPath); err != nil {
		_ = os.Remove(infoPath)
		return Entry{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	return Entry{
		RelPath:     item.RelPath,
		Kind:        item.Kind,
		OriginalAbs: abs,
		StoredPath:  storedPath,
		InfoPath:    infoPath,
		TrashRoot:   root,
		Restorable:  true,
	}, nil
}

func restoreEntry(entry Entry) error {
	if entry.StoredPath == "" || entry.OriginalAbs == "" {
		return fmt.Errorf("%w: incomplete trash entry", ErrEntryMissing)
	}
	if _, err := os.Lstat(entry.StoredPath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("%w: %s", ErrEntryMissing, entry.RelPath)
		}
		return err
	}
	if _, err := os.Lstat(entry.OriginalAbs); err == nil {
		return fmt.Errorf("%w: %s", ErrDestinationExists, entry.RelPath)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(entry.OriginalAbs), 0o755); err != nil {
		return err
	}
	if err := os.Rename(entry.StoredPath, entry.OriginalAbs); err != nil {
		return err
	}
	if entry.InfoPath != "" {
		_ = os.Remove(entry.InfoPath)
	}
	return nil
}

func chooseTrashRoot(abs string) (string, error) {
	home, err := homeTrashRoot()
	if err != nil {
		return "", err
	}
	if sameDevice(abs, filepath.Join(home, "files")) {
		return home, nil
	}
	topdir, err := topdirTrashRoot(abs)
	if err != nil {
		return "", err
	}
	return topdir, nil
}

func homeTrashRoot() (string, error) {
	dataHome := os.Getenv("XDG_DATA_HOME")
	if dataHome == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		dataHome = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(dataHome, "Trash"), nil
}

func topdirTrashRoot(abs string) (string, error) {
	mount, err := mountPointOf(abs)
	if err != nil {
		return "", err
	}
	uid := os.Getuid()
	shared := filepath.Join(mount, ".Trash")
	if info, err := os.Lstat(shared); err == nil &&
		info.IsDir() && info.Mode()&os.ModeSymlink == 0 && info.Mode()&os.ModeSticky != 0 {
		root := filepath.Join(shared, strconv.Itoa(uid))
		if err := os.MkdirAll(root, 0o700); err != nil {
			return "", fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		return root, nil
	}
	root := filepath.Join(mount, ".Trash-"+strconv.Itoa(uid))
	if err := os.MkdirAll(root, 0o700); err != nil {
		return "", fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	return root, nil
}

// mountPointOf walks up until the device changes, returning the last path on
// the source's device. A source on "/" returns "/".
func mountPointOf(abs string) (string, error) {
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	device, ok := deviceOf(info)
	if !ok {
		return "", fmt.Errorf("%w: unknown device", ErrUnavailable)
	}
	current := abs
	if !filepath.IsAbs(current) {
		current, err = filepath.Abs(current)
		if err != nil {
			return "", err
		}
	}
	for {
		parent := filepath.Dir(current)
		if parent == current {
			return current, nil
		}
		parentInfo, err := os.Stat(parent)
		if err != nil {
			return "", err
		}
		parentDevice, ok := deviceOf(parentInfo)
		if !ok || parentDevice != device {
			return current, nil
		}
		current = parent
	}
}

func sameDevice(left, right string) bool {
	leftDevice, leftOK := deviceOfExistingPath(left)
	rightDevice, rightOK := deviceOfExistingPath(right)
	return leftOK && rightOK && leftDevice == rightDevice
}

// deviceOfExistingPath returns the device of path, or of its nearest existing
// ancestor when path does not exist yet. The home trash root (and its files
// directory) is created lazily on the first trash, so comparing against the
// not-yet-created $XDG_DATA_HOME/Trash/files must not fall back to the
// top-directory trash just because the path does not exist.
func deviceOfExistingPath(path string) (uint64, bool) {
	current := filepath.Clean(path)
	for {
		info, err := os.Stat(current)
		if err == nil {
			return deviceOf(info)
		}
		if !errors.Is(err, os.ErrNotExist) {
			return 0, false
		}
		parent := filepath.Dir(current)
		if parent == current {
			return 0, false
		}
		current = parent
	}
}

func deviceOf(info os.FileInfo) (uint64, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, false
	}
	return uint64(stat.Dev), true
}
