//go:build !windows

package localipc

import (
	"context"
	"net"
)

func dialPipe(_ context.Context, _ string) (net.Conn, error) { return nil, ErrClosed }
func listenPipe(_ string) (net.Listener, error)              { return nil, ErrClosed }
