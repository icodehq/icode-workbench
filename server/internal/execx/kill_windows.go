//go:build windows

package execx

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// secondTaskkillDelay bounds how long after the first taskkill the tree gets a
// second chance, in case process creation raced the first attempt.
const secondTaskkillDelay = 2 * time.Second

// terminateTree stops the child and its descendants. taskkill /T /F is the
// primary mechanism; a direct Kill is the fallback when taskkill cannot run.
//
// The first taskkill runs synchronously. Callers may close a PTY console or
// otherwise end the parent as soon as this returns; once the parent is gone
// taskkill can no longer enumerate its descendants, so the tree kill must be
// issued while the parent is still alive.
func terminateTree(proc *os.Process, done <-chan struct{}) {
	select {
	case <-done:
		return
	default:
	}
	runTaskkill(proc)
	time.AfterFunc(secondTaskkillDelay, func() {
		select {
		case <-done:
			return
		default:
		}
		runTaskkill(proc)
	})
}

func runTaskkill(proc *os.Process) {
	exe := taskkillPath()
	cmd := &exec.Cmd{
		Path: exe,
		Args: []string{exe, "/PID", strconv.Itoa(proc.Pid), "/T", "/F"},
		SysProcAttr: &syscall.SysProcAttr{
			HideWindow:    true,
			CreationFlags: createNoWindow,
		},
	}
	if err := cmd.Run(); err != nil {
		// taskkill is missing, blocked, or the tree is already gone; at
		// least stop the direct child.
		_ = proc.Kill()
	}
}

// taskkillPath returns the absolute system taskkill where possible.
func taskkillPath() string {
	if root := os.Getenv("SystemRoot"); root != "" {
		return filepath.Join(root, "System32", "taskkill.exe")
	}
	return "taskkill.exe"
}
