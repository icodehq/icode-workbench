//go:build !windows

package execx

import (
	"os"
	"syscall"
	"time"
)

// killGrace is how long a process group has to honor SIGTERM before SIGKILL.
const killGrace = 500 * time.Millisecond

// terminateTree stops the child and everything in its process group. SIGTERM
// is tried first; SIGKILL follows after killGrace unless done is closed (the
// child was already reaped).
func terminateTree(proc *os.Process, done <-chan struct{}) {
	select {
	case <-done:
		return
	default:
	}
	// The group signal normally covers the child; the direct signal is a
	// fallback for a child that somehow left its group.
	_ = syscall.Kill(-proc.Pid, syscall.SIGTERM)
	_ = proc.Signal(syscall.SIGTERM)
	time.AfterFunc(killGrace, func() {
		select {
		case <-done:
			return
		default:
		}
		_ = syscall.Kill(-proc.Pid, syscall.SIGKILL)
		_ = proc.Kill()
	})
}
