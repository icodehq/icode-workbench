// Package netproxy provides small TCP forwarders used to expose the loopback
// control plane to managed guests such as WSL.
package netproxy

import (
	"context"
	"io"
	"net"
	"sync"
)

// Forward listens on listenAddr and forwards every accepted connection to
// targetAddr. The listener is closed when ctx is done.
func Forward(ctx context.Context, listenAddr, targetAddr string) (net.Listener, error) {
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		return nil, err
	}
	Serve(ctx, ln, targetAddr)
	return ln, nil
}

// Serve forwards connections accepted on ln to targetAddr until ctx is done
// or ln is closed. It takes ownership of ln when ctx is done.
func Serve(ctx context.Context, ln net.Listener, targetAddr string) {
	ServeDynamic(ctx, ln, func() (string, error) { return targetAddr, nil })
}

// ServeDynamic is like Serve but resolves the dial target for every accepted
// connection. It lets a long-lived proxy follow a restarted API that moved to
// a new loopback port without tearing down the listener.
func ServeDynamic(ctx context.Context, ln net.Listener, resolve func() (string, error)) {
	var once sync.Once
	stop := func() {
		once.Do(func() { _ = ln.Close() })
	}
	go func() {
		<-ctx.Done()
		stop()
	}()
	go func() {
		for {
			client, err := ln.Accept()
			if err != nil {
				return
			}
			go forwardConn(ctx, client, resolve)
		}
	}()
}

func forwardConn(ctx context.Context, client net.Conn, resolve func() (string, error)) {
	targetAddr, err := resolve()
	if err != nil || targetAddr == "" {
		_ = client.Close()
		return
	}
	var dialer net.Dialer
	upstream, err := dialer.DialContext(ctx, "tcp", targetAddr)
	if err != nil {
		_ = client.Close()
		return
	}
	// Either side closing tears down both copies. TLS and HTTP clients both
	// close when done, so half-close handling is not needed here.
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(upstream, client)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(client, upstream)
		done <- struct{}{}
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
	_ = client.Close()
	_ = upstream.Close()
}
