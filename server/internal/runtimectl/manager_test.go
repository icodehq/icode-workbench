package runtimectl

import (
	"testing"
	"time"
)

func TestNewManagerDefaultIdleTimeout(t *testing.T) {
	manager := NewManager(ManagerOptions{})
	if manager.opts.IdleTimeout != 30*time.Minute {
		t.Fatalf("default idle timeout = %v, want 30m", manager.opts.IdleTimeout)
	}
	hostMode := NewManager(ManagerOptions{HostMode: true})
	if hostMode.opts.IdleTimeout != -1 {
		t.Fatalf("host-mode idle timeout = %v, want -1", hostMode.opts.IdleTimeout)
	}
	explicit := NewManager(ManagerOptions{IdleTimeout: 2 * time.Minute})
	if explicit.opts.IdleTimeout != 2*time.Minute {
		t.Fatalf("explicit idle timeout = %v, want 2m", explicit.opts.IdleTimeout)
	}
}
