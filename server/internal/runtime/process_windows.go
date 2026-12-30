//go:build windows

package runtime

import (
	"errors"
	"fmt"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

func detachedSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{CreationFlags: windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP}
}

func ProcessStartTime(pid int) (string, error) {
	if pid <= 0 {
		return "", errors.New("invalid pid")
	}
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(handle)
	var creation, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(handle, &creation, &exit, &kernel, &user); err != nil {
		return "", err
	}
	return fmt.Sprintf("win:%d:%d", creation.HighDateTime, creation.LowDateTime), nil
}

func ProcessAlive(pid int, startTime string) bool {
	if pid <= 0 {
		return false
	}
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	_ = windows.CloseHandle(handle)
	if startTime == "" {
		return true
	}
	now, err := ProcessStartTime(pid)
	return err == nil && now == startTime
}

func SignalProcess(pid int, force bool) error {
	if pid <= 0 {
		return errors.New("invalid pid")
	}
	handle, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)
	_ = force
	// Windows has no graceful SIGTERM for detached console-less processes.
	// Host/API state is durable; session daemons keep their children in Job
	// Objects, so termination is safe (crash boundary).
	if err := windows.TerminateProcess(handle, 1); err != nil {
		return err
	}
	time.Sleep(10 * time.Millisecond)
	return nil
}
