package activity

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func ensureDir(path string) error {
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return fmt.Errorf("activity: %s is not a directory", path)
		}
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	return os.MkdirAll(path, 0o700)
}

func atomicWrite(path string, data []byte, mode os.FileMode) error {
	if err := ensureDir(filepath.Dir(path)); err != nil {
		return err
	}
	temporary := fmt.Sprintf("%s.icode-tmp-%d-%d", path, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(temporary, data, mode); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		if runtime.GOOS != "windows" {
			_ = os.Remove(temporary)
			return err
		}
		// Windows cannot atomically replace an existing file with Rename.
		_ = os.Remove(path)
		if retry := os.Rename(temporary, path); retry != nil {
			_ = os.Remove(temporary)
			return retry
		}
	}
	return nil
}

func fileURL(path string) string {
	value := filepath.ToSlash(path)
	if runtime.GOOS == "windows" && !strings.HasPrefix(value, "/") {
		value = "/" + value
	}
	parsed := url.URL{Scheme: "file", Path: value}
	return parsed.String()
}
