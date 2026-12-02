//go:build windows

package ptyx

import (
	"os"

	"golang.org/x/sys/windows"
)

func consoleSize() (int, int) {
	var info windows.ConsoleScreenBufferInfo
	if err := windows.GetConsoleScreenBufferInfo(windows.Handle(os.Stdout.Fd()), &info); err != nil {
		return -1, -1
	}
	return int(info.Size.X), int(info.Size.Y)
}
