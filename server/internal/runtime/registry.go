package runtime

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"time"
)

// StartDetached launches a long-lived runtime process with no inherited stdio.
func StartDetached(bin string, args []string, env []string, logPath string) (*os.Process, error) {
	if strings.TrimSpace(bin) == "" {
		return nil, errors.New("runtime: binary is required")
	}
	info, err := os.Stat(bin)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("runtime: %s is not a regular file", filepath.Base(bin))
	}
	if goruntime.GOOS != "windows" && info.Mode().Perm()&0o022 != 0 {
		return nil, fmt.Errorf("runtime: %s must not be group/other writable", filepath.Base(bin))
	}
	cmd := exec.Command(bin, args...)
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	cmd.SysProcAttr = detachedSysProcAttr()
	if logPath != "" {
		if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
			return nil, err
		}
		logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return nil, err
		}
		cmd.Stdout = logFile
		cmd.Stderr = logFile
		cmd.Stdin = nil
		if err := cmd.Start(); err != nil {
			_ = logFile.Close()
			return nil, fmt.Errorf("start %s: %w", filepath.Base(bin), err)
		}
		_ = logFile.Close()
	} else {
		if err := cmd.Start(); err != nil {
			return nil, fmt.Errorf("start %s: %w", filepath.Base(bin), err)
		}
	}
	proc := cmd.Process
	// Reap in the background so zombies do not accumulate while the manager
	// stays alive. Detached children keep running after manager exit.
	go func() { _ = cmd.Wait() }()
	return proc, nil
}

func (p Paths) SaveProcess(rec ProcessRecord) error {
	if rec.ProcessStart == "" {
		if start, err := ProcessStartTime(rec.PID); err == nil {
			rec.ProcessStart = start
		}
	}
	if rec.StartedAt.IsZero() {
		rec.StartedAt = NowUTC()
	}
	return WriteJSONAtomic(filepath.Join(p.ProcessesDir(), rec.Role+".json"), rec)
}

func (p Paths) LoadProcesses() ([]ProcessRecord, error) {
	entries, err := os.ReadDir(p.ProcessesDir())
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []ProcessRecord
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		var rec ProcessRecord
		if err := ReadJSON(filepath.Join(p.ProcessesDir(), entry.Name()), &rec); err != nil {
			continue
		}
		out = append(out, rec)
	}
	return out, nil
}

func (p Paths) LoadProcess(role string) (*ProcessRecord, error) {
	var rec ProcessRecord
	err := ReadJSON(filepath.Join(p.ProcessesDir(), role+".json"), &rec)
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (p Paths) RemoveProcess(role string) {
	_ = os.Remove(filepath.Join(p.ProcessesDir(), role+".json"))
	_ = os.Remove(filepath.Join(p.PinsDir(), role+".json"))
}

func (p Paths) PinProcess(rec ProcessRecord) error {
	pin := Pin{Role: rec.Role, Version: rec.Version, PID: rec.PID, ProcessStart: rec.ProcessStart, StartedAt: rec.StartedAt}
	if pin.StartedAt.IsZero() {
		pin.StartedAt = NowUTC()
	}
	if pin.ProcessStart == "" {
		if start, err := ProcessStartTime(rec.PID); err == nil {
			pin.ProcessStart = start
		}
	}
	return WriteJSONAtomic(filepath.Join(p.PinsDir(), rec.Role+".json"), pin)
}

func (p Paths) LoadPins() ([]Pin, error) {
	entries, err := os.ReadDir(p.PinsDir())
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Pin
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		var pin Pin
		if err := ReadJSON(filepath.Join(p.PinsDir(), entry.Name()), &pin); err != nil {
			continue
		}
		if ProcessAlive(pin.PID, pin.ProcessStart) {
			out = append(out, pin)
		} else {
			_ = os.Remove(filepath.Join(p.PinsDir(), entry.Name()))
		}
	}
	return out, nil
}

// ProcessIsAlive checks a process record including start-time identity.
func ProcessRecordAlive(rec ProcessRecord) bool {
	return ProcessAlive(rec.PID, rec.ProcessStart)
}

// StopProcess sends SIGTERM then SIGKILL after timeout. It removes stale
// records and pins after exit.
func (p Paths) StopProcess(rec ProcessRecord, timeout time.Duration) error {
	if !ProcessRecordAlive(rec) {
		p.RemoveProcess(rec.Role)
		return nil
	}
	if err := SignalProcess(rec.PID, false); err != nil {
		// Try forced after a short wait below.
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !ProcessRecordAlive(rec) {
			p.RemoveProcess(rec.Role)
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	_ = SignalProcess(rec.PID, true)
	for i := 0; i < 40; i++ {
		if !ProcessRecordAlive(rec) {
			p.RemoveProcess(rec.Role)
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("process %s pid %d did not exit", rec.Role, rec.PID)
}
