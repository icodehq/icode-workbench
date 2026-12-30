//go:build !linux

package localipc

import "net"

// PeerAllowed relies on the socket file mode / pipe DACL and token auth on
// platforms without SO_PEERCRED.
func PeerAllowed(net.Conn) bool { return true }
