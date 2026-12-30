//go:build !linux

package ptyx

type processGuard interface {
	Kill()
	Close()
}

func attachProcessGuard(_ int) processGuard { return nil }
