package execx

import "os"

// TerminateTree stops proc and its descendants. SIGTERM is tried first on
// Unix, with SIGKILL after the grace period; Windows uses taskkill /T /F. The
// escalation is skipped once done is closed, so a reaped process is never
// signalled again (which also avoids signalling a reused PID).
//
// It is exported for ptyx, whose PTY children are also session leaders and can
// reuse the same termination policy.
func TerminateTree(proc *os.Process, done <-chan struct{}) {
	terminateTree(proc, done)
}
