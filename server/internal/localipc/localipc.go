// Package localipc provides per-user local stream sockets for iCode runtime
// control planes. Unix uses a 0600 Unix domain socket; Windows uses a named
// pipe under \\.\pipe\ with the default per-user DACL and token auth.
package localipc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// ErrClosed is returned by a listener after Close.
var ErrClosed = errors.New("localipc: listener closed")

const windowsPipePrefix = `\\.\pipe\`

// Path returns the transport address for a logical name. On Unix callers pass
// an absolute socket path; on Windows a logical name is converted to a pipe.
// Already-mapped \\.\pipe\ endpoints stay idempotent so registry records and
// mapped addresses can be passed back to Listen/Dial without double-prefixing.
func Path(name string) string {
	if runtime.GOOS == "windows" {
		name = strings.TrimSpace(name)
		lower := strings.ToLower(name)
		if strings.HasPrefix(lower, windowsPipePrefix) {
			return windowsPipePrefix + name[len(windowsPipePrefix):]
		}
		name = strings.ReplaceAll(name, `\`, "-")
		name = strings.ReplaceAll(name, "/", "-")
		name = strings.ReplaceAll(name, ":", "-")
		if !strings.HasPrefix(name, "icode-") {
			name = "icode-" + name
		}
		return windowsPipePrefix + name
	}
	return name
}

func prepareSocketDir(path string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(dir, 0o700)
	}
	return nil
}

// Dial connects to a local socket or named pipe. The context bounds the
// connect attempt.
func Dial(ctx context.Context, address string) (net.Conn, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	address = Path(address)
	if runtime.GOOS == "windows" {
		return dialPipe(ctx, address)
	}
	d := net.Dialer{}
	conn, err := d.DialContext(ctx, "unix", address)
	if err != nil {
		return nil, fmt.Errorf("localipc: dial %s: %w", address, err)
	}
	return conn, nil
}

// Listen creates a local listener. On Unix stale socket files are removed only
// when nobody is accepting on them. On Windows address is the pipe name.
func Listen(address string) (net.Listener, error) {
	address = Path(address)
	if runtime.GOOS == "windows" {
		return listenPipe(address)
	}
	if err := prepareSocketDir(address); err != nil {
		return nil, err
	}
	if _, err := os.Lstat(address); err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		conn, dialErr := Dial(ctx, address)
		cancel()
		if dialErr == nil {
			_ = conn.Close()
			return nil, fmt.Errorf("localipc: %s is already in use", address)
		}
		_ = os.Remove(address)
	}
	ln, err := net.Listen("unix", address)
	if err != nil {
		return nil, fmt.Errorf("localipc: listen %s: %w", address, err)
	}
	if err := os.Chmod(address, 0o600); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("localipc: chmod %s: %w", address, err)
	}
	return ln, nil
}

// RemoveStale deletes a Unix socket file if it exists and no listener accepts
// on it. Windows named pipes vanish with their process.
func RemoveStale(address string) {
	if runtime.GOOS == "windows" {
		return
	}
	address = Path(address)
	if _, err := os.Lstat(address); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	if conn, err := Dial(ctx, address); err == nil {
		_ = conn.Close()
		return
	}
	_ = os.Remove(address)
}
