package session_test

import (
	"context"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// TestRealBridgeCodexChat is opt-in: it needs a built bridge, an installed
// Codex CLI, and ANTHROPIC_AUTH_TOKEN for the DeepSeek Responses endpoint. It
// covers full access, a live switch to ask, a real permission round trip, and
// stop/resume through the provider handle.
func TestRealBridgeCodexChat(t *testing.T) {
	command := bridgeE2ECommand(t)
	codex := e2eBinary(t, "ICODE_E2E_CODEX", "codex")
	cfg := deepSeekConfig(t, provider.Codex)
	env := newRealBridgeEnv(t, "codex", []string{codex}, &cfg, command)
	created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)

	env.promptAndComplete(t, created.ID, "Reply with exactly OK. Do not use tools.")

	if mode, err := env.service.UpdateChatPermissionMode(context.Background(), created.ID, session.ChatPermissionAsk); err != nil || mode != session.ChatPermissionAsk {
		t.Fatalf("switch to ask = %q, %v", mode, err)
	}
	second, err := env.service.PromptChat(context.Background(), created.ID,
		"Create a file named bridge-e2e.txt containing ok, then reply with exactly DONE.")
	if err != nil {
		t.Fatal(err)
	}
	request, err := env.awaitRequest(created.ID, "permission", "pending", 60*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.service.RespondChatPermission(context.Background(), created.ID, request.RequestID, "allow"); err != nil {
		t.Fatal(err)
	}
	turn, err := env.awaitTurn(created.ID, second, 120*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if turn.State != "completed" {
		t.Fatalf("permission turn = %+v", turn)
	}

	if _, err := env.service.Stop(context.Background(), created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.Resume(context.Background(), created.ID); err != nil {
		t.Fatal(err)
	}
	env.promptAndComplete(t, created.ID, "Reply with exactly RESUMED. Do not use tools.")
}
