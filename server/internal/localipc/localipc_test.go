//go:build !windows

package localipc

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUnixSocketPermissionsAndStaleRecovery(t *testing.T) {
	// Keep the socket path short: macOS sun_path is ~104 bytes and t.TempDir
	// embeds the full test name plus CI temp prefixes.
	dir, err := os.MkdirTemp("", "ic-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	address := filepath.Join(dir, "run", "control.sock")
	ln, err2 := Listen(address)
	if err2 != nil {
		t.Fatal(err2)
	}
	info, err := os.Stat(address)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("socket mode = %o, want 600", info.Mode().Perm())
	}
	if dirInfo, err := os.Stat(filepath.Dir(address)); err != nil || dirInfo.Mode().Perm() != 0o700 {
		t.Fatalf("socket dir = %v err=%v", dirInfo, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	accepted := make(chan bool, 1)
	go func() {
		conn, err := ln.Accept()
		if err == nil {
			accepted <- PeerAllowed(conn)
			_ = conn.Close()
		}
	}()
	conn, err := Dial(ctx, address)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if !<-accepted {
		t.Fatal("peer check rejected same user")
	}
	// Listening on an in-use socket must fail rather than unlink it.
	if _, err := Listen(address); err == nil {
		t.Fatal("duplicate listen succeeded")
	}
	_ = ln.Close()
	// After close the stale socket file can be replaced.
	ln2, err := Listen(address)
	if err != nil {
		t.Fatalf("listen after stale close: %v", err)
	}
	_ = ln2.Close()
}
