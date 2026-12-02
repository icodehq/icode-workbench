//go:build windows

package execx

import (
	"os"
	"os/exec"
	"syscall"
)

// createNoWindow is CREATE_NO_WINDOW: start a console application without a
// console window.
const createNoWindow = 0x08000000

// newCommand builds the platform-specific exec.Cmd. Batch shims are run
// through cmd.exe with a raw command line; everything else is started
// directly. Children never get a console window.
func newCommand(resolved string, argv []string, env []string, dir string) *exec.Cmd {
	sysAttr := &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	if isCmdShim(resolved) {
		comspec := comspecFromEnv(env)
		sysAttr.CmdLine = windowsCommandLine(comspec, resolved, argv[1:])
		return &exec.Cmd{
			Path:        comspec,
			Args:        []string{comspec},
			Dir:         dir,
			Env:         env,
			SysProcAttr: sysAttr,
		}
	}
	return &exec.Cmd{
		Path:        resolved,
		Args:        append([]string{argv[0]}, argv[1:]...),
		Dir:         dir,
		Env:         env,
		SysProcAttr: sysAttr,
	}
}

// exitSignal on Windows: commands do not report termination signals; the exit
// code carries the outcome.
func exitSignal(*os.ProcessState) os.Signal {
	return nil
}
