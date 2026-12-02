package harness

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func TestExtractVersion(t *testing.T) {
	tests := []struct {
		stdout string
		stderr string
		want   string
	}{
		{"fake 1.2.3", "", "1.2.3"},
		{"v2.0.0-beta.1", "", "2.0.0-beta.1"},
		{"version 1.2.3+build.5", "", "1.2.3+build.5"},
		{"", "warning\n3.4.5\n", "3.4.5"},
		{"one 1.0.0 two 2.0.0", "", "1.0.0"},
		{"version 1.2", "", ""},
		{"abc1.2.3", "", ""},
		{"", "", ""},
	}
	for _, tc := range tests {
		if got := extractVersion(tc.stdout, tc.stderr); got != tc.want {
			t.Errorf("extractVersion(%q, %q) = %q, want %q", tc.stdout, tc.stderr, got, tc.want)
		}
	}
}

func TestDetectIncompatibility(t *testing.T) {
	tests := []struct {
		name   string
		stderr string
		stdout string
		kind   string
		ok     bool
	}{
		{
			name:   "missing platform binary",
			stderr: "Error: missing optional dependency @scope/linux-x64",
			kind:   IncompatibilityMissingPlatformBinary,
			ok:     true,
		},
		{
			name:   "cannot find module",
			stderr: "Error: Cannot find module '@scope/pkg-linux-x64'",
			kind:   IncompatibilityMissingPlatformBinary,
			ok:     true,
		},
		{
			name:   "wrong platform package",
			stderr: "failed to install the right version for this platform",
			kind:   IncompatibilityWrongPlatformPackage,
			ok:     true,
		},
		{
			name:   "exec format",
			stdout: "exec format error",
			kind:   IncompatibilityUnsupportedPlatform,
			ok:     true,
		},
		{
			name:   "unsupported platform",
			stderr: "unsupported platform: win32",
			kind:   IncompatibilityUnsupportedPlatform,
			ok:     true,
		},
		{
			name:   "abi",
			stderr: "Error: NODE_MODULE_VERSION 127 mismatch",
			kind:   IncompatibilityRuntime,
			ok:     true,
		},
		{
			name:   "glibc",
			stderr: "version `GLIBC_2.39' not found",
			kind:   IncompatibilityRuntime,
			ok:     true,
		},
		{
			name:   "case insensitive",
			stderr: "EXEC FORMAT ERROR",
			kind:   IncompatibilityUnsupportedPlatform,
			ok:     true,
		},
		{
			name:   "crosses newline",
			stderr: "missing optional dependency\n(x)\nlinux",
			kind:   IncompatibilityMissingPlatformBinary,
			ok:     true,
		},
		{
			name:   "none",
			stderr: "everything is fine",
			ok:     false,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			kind, ok := detectIncompatibility(tc.stderr, tc.stdout)
			if ok != tc.ok || kind != tc.kind {
				t.Fatalf("detectIncompatibility() = %q, %v; want %q, %v", kind, ok, tc.kind, tc.ok)
			}
		})
	}
}

func TestClassifyProbe(t *testing.T) {
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}
	launch := []string{"/bin/fake", "--go"}

	t.Run("caller cancellation is an error", func(t *testing.T) {
		det, err := classifyProbe(def, probeEvidence{}, launch, true, context.Canceled)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v, want context.Canceled", err)
		}
		if !reflect.DeepEqual(det, Detection{}) {
			t.Fatalf("detection = %+v, want zero", det)
		}
	})

	tests := []struct {
		name         string
		evidence     probeEvidence
		parseVersion bool
		wantStatus   Status
		wantReason   string
		wantIncompat string
		wantVersion  string
		wantArgv     []string
	}{
		{
			name:       "timeout",
			evidence:   probeEvidence{err: &execx.TimeoutError{Timeout: time.Second}},
			wantStatus: DetectionFailed, wantReason: ReasonTimeout,
		},
		{
			name:       "canceled without context error",
			evidence:   probeEvidence{err: &execx.CanceledError{Cause: context.Canceled}},
			wantStatus: DetectionFailed, wantReason: ReasonSpawnError,
		},
		{
			name:       "not found",
			evidence:   probeEvidence{err: &execx.StartError{Path: "/bin/fake", Err: fs.ErrNotExist}},
			wantStatus: Unavailable, wantReason: ReasonNotFound,
		},
		{
			name:       "permission denied",
			evidence:   probeEvidence{err: &execx.StartError{Path: "/bin/fake", Err: fs.ErrPermission}},
			wantStatus: Unavailable, wantReason: ReasonPermissionDenied,
		},
		{
			name:       "other start error",
			evidence:   probeEvidence{err: &execx.StartError{Path: "/bin/fake", Err: errors.New("boom")}},
			wantStatus: DetectionFailed, wantReason: ReasonSpawnError,
		},
		{
			name:       "other runner error",
			evidence:   probeEvidence{err: errors.New("boom")},
			wantStatus: DetectionFailed, wantReason: ReasonSpawnError,
		},
		{
			name:       "signal",
			evidence:   probeEvidence{signal: os.Interrupt, exitCode: -1},
			wantStatus: DetectionFailed, wantReason: ReasonTerminatedBySignal,
		},
		{
			name:         "available",
			evidence:     probeEvidence{stdout: "fake 1.2.3", exitCode: 0},
			parseVersion: true,
			wantStatus:   Available,
			wantVersion:  "1.2.3",
			wantArgv:     []string{"/bin/fake", "--go"},
		},
		{
			name:         "available without version",
			evidence:     probeEvidence{stdout: "fake 1.2.3", exitCode: 0},
			parseVersion: false,
			wantStatus:   Available,
			wantArgv:     []string{"/bin/fake", "--go"},
		},
		{
			name:         "incompatible",
			evidence:     probeEvidence{stderr: "exec format error", exitCode: 1},
			parseVersion: true,
			wantStatus:   Unavailable, wantReason: ReasonIncompatibleInstallation,
			wantIncompat: IncompatibilityUnsupportedPlatform,
		},
		{
			name:         "ambiguous nonzero",
			evidence:     probeEvidence{stderr: "boom", exitCode: 2},
			parseVersion: true,
			wantStatus:   DetectionFailed, wantReason: ReasonNonzeroExit,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			det, err := classifyProbe(def, tc.evidence, launch, tc.parseVersion, nil)
			if err != nil {
				t.Fatalf("classifyProbe error: %v", err)
			}
			if det.Status != tc.wantStatus || det.Reason != tc.wantReason || det.Incompatibility != tc.wantIncompat {
				t.Fatalf("detection = %+v, want status %q reason %q incompat %q", det, tc.wantStatus, tc.wantReason, tc.wantIncompat)
			}
			if det.Version != tc.wantVersion {
				t.Errorf("Version = %q, want %q", det.Version, tc.wantVersion)
			}
			if !reflect.DeepEqual(det.Argv, tc.wantArgv) {
				t.Errorf("Argv = %v, want %v", det.Argv, tc.wantArgv)
			}
		})
	}
}

func TestClassifyProbeCopiesLaunchArgv(t *testing.T) {
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}
	launch := []string{"/bin/fake", "--go"}
	det, err := classifyProbe(def, probeEvidence{exitCode: 0}, launch, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	launch[0] = "mutated"
	if det.Argv[0] != "/bin/fake" {
		t.Errorf("Detection.Argv aliases the caller's slice: %v", det.Argv)
	}
}
