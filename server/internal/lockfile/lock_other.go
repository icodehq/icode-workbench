//go:build !unix && !windows

package lockfile

// Lock is a no-op placeholder on unsupported platforms.
type Lock struct{}

// Acquire always returns ErrUnsupported.
func Acquire(string) (*Lock, error) { return nil, ErrUnsupported }

// Close is a no-op.
func (l *Lock) Close() error { return nil }
