package main

import (
	"os"
	"testing"
)

func TestBridgeEnvironmentIsScopedToTheBridgeChild(t *testing.T) {
	t.Setenv("ICODE_BRIDGE_ENV", `{"ELECTRON_RUN_AS_NODE":"1","ICODE_TEST_FLAG":"yes"}`)
	env := bridgeEnvironment()
	if len(env) != 2 {
		t.Fatalf("env = %v", env)
	}
	found := map[string]bool{}
	for _, entry := range env {
		found[entry] = true
	}
	if !found["ELECTRON_RUN_AS_NODE=1"] || !found["ICODE_TEST_FLAG=yes"] {
		t.Fatalf("env = %v", env)
	}
}

func TestBridgeEnvironmentIgnoresInvalidJSON(t *testing.T) {
	t.Setenv("ICODE_BRIDGE_ENV", "{")
	if env := bridgeEnvironment(); env != nil {
		t.Fatalf("env = %v", env)
	}
	_ = os.Unsetenv("ICODE_BRIDGE_ENV")
}

func TestBridgeCommandRequiresScript(t *testing.T) {
	if command := bridgeCommand("", ""); command != nil {
		t.Fatalf("empty script = %v", command)
	}
	command := bridgeCommand("", "/tmp/bridge.mjs")
	if len(command) != 2 || command[0] != "node" || command[1] != "/tmp/bridge.mjs" {
		t.Fatalf("command = %v", command)
	}
}
