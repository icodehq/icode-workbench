// Package lockfile provides a process-wide advisory lock on a file.
//
// The lock is advisory: all iCode processes that open the same path cooperate.
// It prevents two icode-api or two icodelet processes from mutating the same
// data directory.
package lockfile

import "errors"

// ErrLocked means another process holds the lock.
var ErrLocked = errors.New("lockfile: already locked by another process")

// ErrUnsupported means the platform has no implementation.
var ErrUnsupported = errors.New("lockfile: unsupported platform")
