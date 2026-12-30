//go:build !windows

package runtime

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

func detachedSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setsid: true}
}

// ProcessStartTime returns a stable identity for a running process.
func ProcessStartTime(pid int) (string, error) {
	if pid <= 0 {
		return "", errors.New("invalid pid")
	}
	if runtime.GOOS == "linux" {
		data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
		if err != nil {
			return "", err
		}
		text := string(data)
		// comm is parenthesized and may contain spaces; fields after the final
		// ')' are space separated and start at field 3. starttime is field 22.
		closeIdx := strings.LastIndex(text, ")")
		if closeIdx < 0 {
			return "", errors.New("malformed proc stat")
		}
		fields := strings.Fields(text[closeIdx+1:])
		if len(fields) < 20 {
			return "", errors.New("short proc stat")
		}
		return "proc:" + fields[19], nil
	}
	cmd := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(pid))
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	value := strings.TrimSpace(string(out))
	if value == "" {
		return "", errors.New("process not found")
	}
	return "ps:" + value, nil
}

func ProcessAlive(pid int, startTime string) bool {
	if pid <= 0 {
		return false
	}
	if err := syscall.Kill(pid, 0); err != nil && !errors.Is(err, syscall.EPERM) {
		return false
	}
	now, err := ProcessStartTime(pid)
	if err != nil {
		return false
	}
	if startTime != "" && startTime != now {
		return false
	}
	return true
}

func SignalProcess(pid int, force bool) error {
	if pid <= 0 {
		return errors.New("invalid pid")
	}
	if force {
		return syscall.Kill(pid, syscall.SIGKILL)
	}
	return syscall.Kill(pid, syscall.SIGTERM)
}
