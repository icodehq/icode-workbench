package ptyx

import "syscall"

// spawnSpec is what the platform layer contributes to a PTY spawn: the path
// (argv[0]) to start and optional Windows process attributes.
type spawnSpec struct {
	Path        string
	SysProcAttr *syscall.SysProcAttr
}
