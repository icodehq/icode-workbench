package netproxy

import (
	"context"
	"io"
	"net"
	"sync/atomic"
	"testing"
	"time"
)

func TestForwardProxiesTCPAndStopsOnCancel(t *testing.T) {
	echoLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer echoLn.Close()
	go func() {
		for {
			conn, err := echoLn.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.Copy(c, c)
			}(conn)
		}
	}()

	ctx, cancel := context.WithCancel(context.Background())
	proxyLn, err := Forward(ctx, "127.0.0.1:0", echoLn.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialTimeout("tcp", proxyLn.Addr().String(), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := conn.Write([]byte("hello")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 5)
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatal(err)
	}
	if string(buf) != "hello" {
		t.Fatalf("echo = %q", string(buf))
	}

	cancel()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if _, err := net.DialTimeout("tcp", proxyLn.Addr().String(), 200*time.Millisecond); err != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("proxy listener still accepting after cancel")
		}
	}
}

func TestServeDynamicFollowsChangedTarget(t *testing.T) {
	startEcho := func(name string) (net.Listener, func()) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		go func() {
			for {
				conn, err := ln.Accept()
				if err != nil {
					return
				}
				go func(c net.Conn) {
					defer c.Close()
					buf := make([]byte, 16)
					n, err := c.Read(buf)
					if err == nil {
						_, _ = c.Write([]byte(name + ":" + string(buf[:n])))
					}
				}(conn)
			}
		}()
		return ln, func() { _ = ln.Close() }
	}
	first, closeFirst := startEcho("first")
	defer closeFirst()
	second, closeSecond := startEcho("second")
	defer closeSecond()
	var target atomic.Value
	target.Store(first.Addr().String())
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	proxyLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ServeDynamic(ctx, proxyLn, func() (string, error) { return target.Load().(string), nil })

	probe := func() string {
		conn, err := net.DialTimeout("tcp", proxyLn.Addr().String(), 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		if _, err := conn.Write([]byte("hi")); err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 32)
		n, err := conn.Read(buf)
		if err != nil {
			t.Fatal(err)
		}
		return string(buf[:n])
	}
	if got := probe(); got != "first:hi" {
		t.Fatalf("first probe = %q", got)
	}
	target.Store(second.Addr().String())
	if got := probe(); got != "second:hi" {
		t.Fatalf("second probe = %q", got)
	}
}
