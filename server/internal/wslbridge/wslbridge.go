// Package wslbridge runs a Windows-side transport bridge for a WSL guest host.
package wslbridge

import (
	"context"
	"errors"
	"log/slog"
)

// ErrUnsupported is returned on platforms without WSL.
var ErrUnsupported = errors.New("wslbridge: WSL bridge is only supported on Windows")

// DistroInfo is one WSL distribution reported by `wsl.exe -l -v`.
type DistroInfo struct {
	Name     string `json:"name"`
	State    string `json:"state"`
	Version  int    `json:"version"`
	Default  bool   `json:"default"`
	SafeName string `json:"safeName"`
}

// Options configures one WSL bridge run.
type Options struct {
	APIURL   string
	CAFile   string
	DataRoot string
	GuestDir string
	Distro   string
	Name     string
	Version  string
	Logger   *slog.Logger
	// ProfileDir is the Windows iCode profile directory. The legacy app scopes
	// its WSL host and worktree directories by a hash of this path; the new
	// guest reuses the same scope so existing worktrees stay where they are.
	ProfileDir string
	// Scope overrides the profile-derived scope (a 12-character lowercase hex
	// string). The desktop shell computes it from the exact Electron path.
	Scope string
	// LegacyDB is the pre-rewrite profile's icode.sqlite. When set, the bridge
	// snapshots it and imports matching WSL rows into the guest host database
	// before starting the guest.
	LegacyDB string
}

// Run starts the bridge CLI. It is implemented on Windows and returns
// ErrUnsupported elsewhere.
func Run(ctx context.Context, args []string, version string) error {
	return run(ctx, args, version)
}

// List reports the installed WSL distributions. It is implemented on Windows
// and returns ErrUnsupported elsewhere.
func List(ctx context.Context) ([]DistroInfo, error) {
	return list(ctx)
}
