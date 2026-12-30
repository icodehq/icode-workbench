//go:build windows

package localipc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const pipeBufSize = 64 * 1024

type pipeListener struct {
	address string
	closed  chan struct{}
	ready   chan struct{}
	mu      sync.Mutex
	pending []net.Conn
}

// pipeSecurityAttributes restricts named pipe access to the current user
// (owner) so other local accounts cannot connect to runtime/host control IPC.
func pipeSecurityAttributes() (*windows.SecurityAttributes, error) {
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;GA;;;OW)")
	if err != nil {
		return nil, fmt.Errorf("localipc: pipe security descriptor: %w", err)
	}
	return &windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: sd,
	}, nil
}

func listenPipe(address string) (net.Listener, error) {
	name, err := windows.UTF16PtrFromString(address)
	if err != nil {
		return nil, err
	}
	sa, err := pipeSecurityAttributes()
	if err != nil {
		return nil, err
	}
	// Probe that the pipe name can be created before starting the accept loop.
	// Overlapped mode is required: a synchronous named-pipe handle serializes
	// its pending ReadFile/WriteFile calls, which deadlocks full-duplex JSON-RPC
	// where a reader is waiting while the peer writes responses.
	h, err := windows.CreateNamedPipe(name,
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT,
		windows.PIPE_UNLIMITED_INSTANCES, pipeBufSize, pipeBufSize, 0, sa)
	if err != nil {
		return nil, fmt.Errorf("localipc: create pipe %s: %w", address, err)
	}
	l := &pipeListener{address: address, closed: make(chan struct{}), ready: make(chan struct{}, 1)}
	go func() {
		// Use the probe instance for the first client.
		l.serveHandle(h)
	}()
	return l, nil
}

func (l *pipeListener) serveHandle(first windows.Handle) {
	handle := first
	for {
		if handle == 0 {
			name, err := windows.UTF16PtrFromString(l.address)
			if err != nil {
				return
			}
			sa, saErr := pipeSecurityAttributes()
			if saErr != nil {
				return
			}
			handle, err = windows.CreateNamedPipe(name,
				windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED,
				windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT,
				windows.PIPE_UNLIMITED_INSTANCES, pipeBufSize, pipeBufSize, 0, sa)
			if err != nil {
				select {
				case <-l.closed:
					return
				default:
				}
				time.Sleep(10 * time.Millisecond)
				continue
			}
		}
		if err := connectPipe(handle); err != nil {
			_ = windows.CloseHandle(handle)
			handle = 0
			select {
			case <-l.closed:
				return
			default:
				time.Sleep(10 * time.Millisecond)
				continue
			}
		}
		f := &pipeConn{File: os.NewFile(uintptr(handle), l.address), address: l.address}
		l.deliver(f)
		handle = 0
	}
}

func connectPipe(handle windows.Handle) error {
	overlapped := new(windows.Overlapped)
	err := windows.ConnectNamedPipe(handle, overlapped)
	if err == nil || errors.Is(err, syscall.Errno(windows.ERROR_PIPE_CONNECTED)) {
		return nil
	}
	if errors.Is(err, syscall.Errno(windows.ERROR_IO_PENDING)) {
		var done uint32
		err = windows.GetOverlappedResult(handle, overlapped, &done, true)
		if err == nil || errors.Is(err, syscall.Errno(windows.ERROR_PIPE_CONNECTED)) {
			return nil
		}
	}
	return err
}

func (l *pipeListener) deliver(conn net.Conn) {
	// pipeListener.Accept is implemented by polling a channel of accepted
	// connections. To keep the type small, store pending connections here.
	l.mu.Lock()
	l.pending = append(l.pending, conn)
	l.mu.Unlock()
	select {
	case l.ready <- struct{}{}:
	default:
	}
}

func (l *pipeListener) Accept() (net.Conn, error) {
	for {
		l.mu.Lock()
		if len(l.pending) > 0 {
			c := l.pending[0]
			l.pending = l.pending[1:]
			l.mu.Unlock()
			return c, nil
		}
		l.mu.Unlock()
		select {
		case <-l.closed:
			return nil, ErrClosed
		case <-l.ready:
		}
	}
}

func (l *pipeListener) Close() error {
	select {
	case <-l.closed:
		return nil
	default:
		close(l.closed)
		return nil
	}
}

func (l *pipeListener) Addr() net.Addr { return pipeAddr(l.address) }

type pipeAddr string

func (a pipeAddr) Network() string { return "pipe" }
func (a pipeAddr) String() string  { return string(a) }

type pipeConn struct {
	*os.File
	address string
}

func (c *pipeConn) LocalAddr() net.Addr  { return pipeAddr(c.address) }
func (c *pipeConn) RemoteAddr() net.Addr { return pipeAddr(c.address) }
func (c *pipeConn) SetDeadline(t time.Time) error {
	return c.File.SetDeadline(t)
}
func (c *pipeConn) SetReadDeadline(t time.Time) error  { return c.File.SetReadDeadline(t) }
func (c *pipeConn) SetWriteDeadline(t time.Time) error { return c.File.SetWriteDeadline(t) }

func dialPipe(ctx context.Context, address string) (net.Conn, error) {
	name, err := windows.UTF16PtrFromString(address)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(5 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	for {
		h, err := windows.CreateFile(name,
			windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil,
			windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
		if err == nil {
			return &pipeConn{File: os.NewFile(uintptr(h), address), address: address}, nil
		}
		if !errors.Is(err, syscall.Errno(windows.ERROR_PIPE_BUSY)) && !errors.Is(err, syscall.Errno(windows.ERROR_FILE_NOT_FOUND)) {
			return nil, fmt.Errorf("localipc: dial %s: %w", address, err)
		}
		if time.Now().After(deadline) {
			return nil, fmt.Errorf("localipc: dial %s: %w", address, err)
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("localipc: dial %s: %w (last pipe error: %v)", address, ctx.Err(), err)
		case <-time.After(25 * time.Millisecond):
		}
	}
}
