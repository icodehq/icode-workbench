//go:build linux

package localipc

import (
	"net"
	"os"

	"golang.org/x/sys/unix"
)

// PeerAllowed verifies that a Unix socket peer runs as the current user.
func PeerAllowed(conn net.Conn) bool {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return true
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return false
	}
	var ucred *unix.Ucred
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		ucred, sockErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil || sockErr != nil || ucred == nil {
		return false
	}
	return int(ucred.Uid) == os.Getuid()
}
