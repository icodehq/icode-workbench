package gitx

import (
	"os"
	"path/filepath"
)

// Host is the filesystem seam used for operation markers, symlink flags, and
// path canonicalization. The default implementation is the OS filesystem; the
// agent runs inside the target environment, so this is local. The seam keeps
// tests deterministic and leaves room for future remote hosts.
type Host interface {
	Stat(name string) (os.FileInfo, error)
	Lstat(name string) (os.FileInfo, error)
	EvalSymlinks(path string) (string, error)
}

type osHost struct{}

func (osHost) Stat(name string) (os.FileInfo, error)    { return os.Stat(name) }
func (osHost) Lstat(name string) (os.FileInfo, error)   { return os.Lstat(name) }
func (osHost) EvalSymlinks(path string) (string, error) { return filepath.EvalSymlinks(path) }
