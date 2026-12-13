package session_test

import (
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// The real-harness matrix proves each bridge adapter through the Go host:
// session.Service -> agentbridge -> bridgewire -> icode-bridge -> provider.

func TestRealBridgeClaudeChat(t *testing.T) {
	command := bridgeE2ECommand(t)
	claude := e2eBinary(t, "ICODE_E2E_CLAUDE", "claude")
	env := newRealBridgeEnv(t, "claude", []string{claude}, nil, command)
	created := env.create(t, "claude", "", session.ChatPermissionFullAccess)
	env.promptAndComplete(t, created.ID, "Reply with exactly OK. Do not use tools.")
	if _, err := env.awaitMessage(created.ID, "OK", 10*time.Second); err != nil {
		t.Fatal(err)
	}
}

func TestRealBridgeOpencodeChat(t *testing.T) {
	command := bridgeE2ECommand(t)
	opencode := e2eBinary(t, "ICODE_E2E_OPENCODE", "opencode")
	cfg := deepSeekConfig(t, provider.OpenCode)
	env := newRealBridgeEnv(t, "opencode", []string{opencode}, &cfg, command)
	created := env.create(t, "opencode", "prv_e2e", session.ChatPermissionFullAccess)
	env.promptAndComplete(t, created.ID, "Reply with exactly OK. Do not use tools.")
	if _, err := env.awaitMessage(created.ID, "OK", 10*time.Second); err != nil {
		t.Fatal(err)
	}
}

func TestRealBridgePiChat(t *testing.T) {
	command := bridgeE2ECommand(t)
	pi := e2eBinary(t, "ICODE_E2E_PI", "pi")
	cfg := deepSeekConfig(t, provider.Pi)
	env := newRealBridgeEnv(t, "pi", []string{pi}, &cfg, command)
	created := env.create(t, "pi", "prv_e2e", session.ChatPermissionFullAccess)
	env.promptAndComplete(t, created.ID, "Reply with exactly OK. Do not use tools.")
	if _, err := env.awaitMessage(created.ID, "OK", 10*time.Second); err != nil {
		t.Fatal(err)
	}
}
