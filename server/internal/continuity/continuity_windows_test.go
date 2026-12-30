//go:build windows

package continuity_test

import "testing"

// The upgrade-continuity E2E harness spawns POSIX processes and real
// detached runtime binaries; Windows execution is covered by the platform
// code paths' cross-compile checks and dedicated Windows CI environments.
func TestUpgradeContinuityRequiresUnixHost(t *testing.T) {
	t.Skip("upgrade-continuity end-to-end harness runs on Unix hosts; Windows runtime paths are cross-compiled and tracked in verification/upgrade-continuity/report.md")
}
