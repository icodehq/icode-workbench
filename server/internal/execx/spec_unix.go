//go:build !windows

package execx

import (
	"os"
	"os/exec"
	"syscall"
)

// newCommand builds the platform-specific exec.Cmd. Unix children lead their
// own process group so a kill can reach the whole tree.
func newCommand(resolved string, argv []string, env []string, dir string) *exec.Cmd {
	return &exec.Cmd{
		Path: resolved,
		Args: argv,
		Dir:  dir,
		Env:  env,
		SysProcAttr: &syscall.SysProcAttr{
			Setpgid: true,
		},
	}
}

// exitSignal reports the signal that terminated the process, if any.
func exitSignal(state *os.ProcessState) os.Signal {
	if state == nil {
		return nil
	}
	status, ok := state.Sys().(syscall.WaitStatus)
	if !ok || !status.Signaled() {
		return nil
	}
	return status.Signal()
}
