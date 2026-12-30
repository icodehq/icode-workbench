//go:build linux

package ptyx

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

type processGuard interface {
	Kill()
	Close()
}

// attachProcessGuard places the PTY leader in a cgroup v2 child when the
// current user has a delegated cgroup subtree (or ICODE_CGROUP_PARENT names
// one). On systems without delegation it returns nil and ptyx keeps using
// process-group SIGTERM/SIGKILL, so normal desktops are unaffected.
func attachProcessGuard(pid int) processGuard {
	parent := strings.TrimSpace(os.Getenv("ICODE_CGROUP_PARENT"))
	if parent == "" {
		parent = currentCgroupDir()
	}
	if parent == "" {
		return nil
	}
	if _, err := os.Stat(filepath.Join(parent, "cgroup.procs")); err != nil {
		return nil
	}
	buf := make([]byte, 4)
	_, _ = rand.Read(buf)
	dir := filepath.Join(parent, "icode-"+strconv.Itoa(pid)+"-"+hex.EncodeToString(buf))
	if err := os.Mkdir(dir, 0o700); err != nil {
		return nil
	}
	if err := os.WriteFile(filepath.Join(dir, "cgroup.procs"), []byte(strconv.Itoa(pid)+"\n"), 0o600); err != nil {
		_ = os.Remove(dir)
		return nil
	}
	return &cgroupGuard{dir: dir}
}

func currentCgroupDir() string {
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		// cgroup v2 unified hierarchy: 0::/path
		if !strings.HasPrefix(line, "0::") {
			continue
		}
		rel := strings.TrimSpace(strings.TrimPrefix(line, "0::"))
		if rel == "" {
			rel = "/"
		}
		dir := filepath.Join("/sys/fs/cgroup", filepath.FromSlash(strings.TrimPrefix(rel, "/")))
		if _, err := os.Stat(filepath.Join(dir, "cgroup.controllers")); err == nil {
			return dir
		}
	}
	return ""
}

type cgroupGuard struct {
	dir string
}

func (g *cgroupGuard) Kill() {
	if g == nil || g.dir == "" {
		return
	}
	// cgroup.kill (kernel 5.14+) atomically signals the whole subtree. If it
	// is unavailable, fall back to signalling each PID in cgroup.procs.
	if err := os.WriteFile(filepath.Join(g.dir, "cgroup.kill"), []byte("1\n"), 0o600); err == nil {
		return
	}
	data, err := os.ReadFile(filepath.Join(g.dir, "cgroup.procs"))
	if err != nil {
		return
	}
	for _, field := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(field)
		if err != nil || pid <= 0 {
			continue
		}
		_ = syscall.Kill(-pid, syscall.SIGKILL)
		_ = syscall.Kill(pid, syscall.SIGKILL)
	}
}

func (g *cgroupGuard) Close() {
	if g == nil || g.dir == "" {
		return
	}
	g.Kill()
	for i := 0; i < 20; i++ {
		if err := os.Remove(g.dir); err == nil || errors.Is(err, os.ErrNotExist) {
			return
		}
		// The cgroup becomes removable after the last task exits.
		syscall.Nanosleep(&syscall.Timespec{Sec: 0, Nsec: 50_000_000}, nil)
	}
}
