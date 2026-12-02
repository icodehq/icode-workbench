//go:build linux || darwin

package ptyx

import (
	"os"

	"golang.org/x/sys/unix"
)

func consoleSize() (int, int) {
	ws, err := unix.IoctlGetWinsize(int(os.Stdin.Fd()), unix.TIOCGWINSZ)
	if err != nil {
		return -1, -1
	}
	return int(ws.Col), int(ws.Row)
}
