package main

import (
	"flag"
	"reflect"
	"testing"
	"time"
)

func registeredFlags(t *testing.T, args ...string) commonFlags {
	t.Helper()
	flags := commonFlags{}
	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	flags.register(fs)
	if err := fs.Parse(args); err != nil {
		t.Fatalf("parse flags %v: %v", args, err)
	}
	return flags
}

func hasIdleTimeoutArg(args []string, value string) bool {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--idle-timeout" && args[i+1] == value {
			return true
		}
	}
	return false
}

func hasFlag(args []string, name string) bool {
	for _, arg := range args {
		if arg == name {
			return true
		}
	}
	return false
}

func TestIdleTimeoutDefaultsToManagerDefault(t *testing.T) {
	t.Setenv("ICODE_RUNTIME_IDLE_TIMEOUT", "")
	flags := registeredFlags(t)
	if flags.idleTimeout != 0 {
		t.Fatalf("default idle timeout = %v, want 0 (manager default 30m)", flags.idleTimeout)
	}
	if hasFlag(flags.managerArgs(), "--idle-timeout") {
		t.Fatalf("manager args should omit --idle-timeout by default: %v", flags.managerArgs())
	}
}

func TestIdleTimeoutEnvOverrideReachesManagerArgs(t *testing.T) {
	t.Setenv("ICODE_RUNTIME_IDLE_TIMEOUT", "2m")
	flags := registeredFlags(t)
	if flags.idleTimeout != 2*time.Minute {
		t.Fatalf("idle timeout = %v, want 2m", flags.idleTimeout)
	}
	args := flags.managerArgs()
	if !hasIdleTimeoutArg(args, "2m0s") {
		t.Fatalf("manager args missing --idle-timeout 2m: %v", args)
	}
}

func TestIdleTimeoutEnvInvalidFallsBackToDefault(t *testing.T) {
	for _, raw := range []string{"not-a-duration", "0s", "-5s", "  "} {
		t.Setenv("ICODE_RUNTIME_IDLE_TIMEOUT", raw)
		flags := registeredFlags(t)
		if flags.idleTimeout != 0 {
			t.Fatalf("env %q -> idle timeout %v, want 0", raw, flags.idleTimeout)
		}
		if hasFlag(flags.managerArgs(), "--idle-timeout") {
			t.Fatalf("env %q -> manager args unexpectedly include --idle-timeout: %v", raw, flags.managerArgs())
		}
	}
}

func TestExplicitIdleTimeoutFlagOverridesEnv(t *testing.T) {
	t.Setenv("ICODE_RUNTIME_IDLE_TIMEOUT", "2m")
	flags := registeredFlags(t, "--idle-timeout", "90s")
	if flags.idleTimeout != 90*time.Second {
		t.Fatalf("idle timeout = %v, want 90s", flags.idleTimeout)
	}
	if !hasIdleTimeoutArg(flags.managerArgs(), "1m30s") {
		t.Fatalf("manager args missing explicit 1m30s: %v", flags.managerArgs())
	}
}

func TestIdleTimeoutEnvDoesNotChangeOtherManagerArgs(t *testing.T) {
	t.Setenv("ICODE_RUNTIME_IDLE_TIMEOUT", "2m")
	flags := registeredFlags(t)
	flags.profileDir = "/tmp/profile"
	flags.runtimeRoot = "/tmp/runtime"
	flags.version = "0.106.4"
	args := flags.managerArgs()
	wantPrefix := []string{"--profile-dir", "/tmp/profile", "--runtime-root", "/tmp/runtime", "--version", "0.106.4"}
	if !reflect.DeepEqual(args[:len(wantPrefix)], wantPrefix) {
		t.Fatalf("manager args prefix = %v, want %v", args[:len(wantPrefix)], wantPrefix)
	}
	if !hasIdleTimeoutArg(args, "2m0s") {
		t.Fatalf("manager args missing --idle-timeout 2m: %v", args)
	}
}
