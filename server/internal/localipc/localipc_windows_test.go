//go:build windows

package localipc

import (
	"context"
	"fmt"
	"net"
	"os"
	"testing"
	"time"
)

func TestPathNormalizesMappedPipeIdempotently(t *testing.T) {
	logical := "icode-sessiond-abc"
	mapped := `\\.\pipe\icode-sessiond-abc`
	if got := Path(logical); got != mapped {
		t.Fatalf("Path(%q) = %q, want %q", logical, got, mapped)
	}
	if got := Path(mapped); got != mapped {
		t.Fatalf("Path(mapped) = %q, want %q", got, mapped)
	}
	if got := Path(`\\.\PIPE\icode-sessiond-abc`); got != mapped {
		t.Fatalf("Path(uppercase prefix) = %q, want %q", got, mapped)
	}
	raw := "host/abc:def"
	wantRaw := `\\.\pipe\icode-host-abc-def`
	if got := Path(raw); got != wantRaw {
		t.Fatalf("Path(%q) = %q, want %q", raw, got, wantRaw)
	}
	if got := Path(wantRaw); got != wantRaw {
		t.Fatalf("Path(raw mapped) = %q, want %q", got, wantRaw)
	}
	// An already-mapped endpoint with a non-icode name is left intact.
	custom := `\\.\pipe\custom-name`
	if got := Path(custom); got != custom {
		t.Fatalf("Path(%q) = %q, want %q", custom, got, custom)
	}
}

func TestListenDialLogicalAndMappedEndpoints(t *testing.T) {
	cases := []struct {
		name         string
		listenMapped bool
		dialMapped   bool
	}{
		{name: "logical-to-logical"},
		{name: "logical-to-mapped", dialMapped: true},
		{name: "mapped-to-logical", listenMapped: true},
		{name: "mapped-to-mapped", listenMapped: true, dialMapped: true},
	}
	for i, tc := range cases {
		logical := fmt.Sprintf("icode-localipc-test-%d-%d", os.Getpid(), i)
		mapped := Path(logical)
		listenAddr := logical
		if tc.listenMapped {
			listenAddr = mapped
		}
		dialAddr := logical
		if tc.dialMapped {
			dialAddr = mapped
		}
		t.Run(tc.name, func(t *testing.T) {
			ln, err := Listen(listenAddr)
			if err != nil {
				t.Fatalf("Listen(%q): %v", listenAddr, err)
			}
			defer ln.Close()
			accepted := make(chan net.Conn, 1)
			go func() {
				conn, err := ln.Accept()
				if err == nil {
					accepted <- conn
				}
			}()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			conn, err := Dial(ctx, dialAddr)
			if err != nil {
				t.Fatalf("Dial(%q): %v", dialAddr, err)
			}
			defer conn.Close()
			select {
			case peer := <-accepted:
				defer peer.Close()
				if _, err := conn.Write([]byte("ping\n")); err != nil {
					t.Fatalf("write: %v", err)
				}
				line := make([]byte, 5)
				if _, err := peer.Read(line); err != nil {
					t.Fatalf("peer read: %v", err)
				}
				if string(line) != "ping\n" {
					t.Fatalf("peer read = %q", line)
				}
				if _, err := peer.Write([]byte("pong\n")); err != nil {
					t.Fatalf("peer write: %v", err)
				}
				reply := make([]byte, 5)
				if _, err := conn.Read(reply); err != nil {
					t.Fatalf("client read: %v", err)
				}
				if string(reply) != "pong\n" {
					t.Fatalf("client read = %q", reply)
				}
			case <-ctx.Done():
				t.Fatal("listener did not accept the mapped pipe dial")
			}
		})
	}
}
