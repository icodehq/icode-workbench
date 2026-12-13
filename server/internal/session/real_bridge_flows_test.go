package session_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// TestRealBridgeCodexQuestion exercises a real provider question round trip:
// the Codex request_user_input tool raises a host question, the host answers,
// and the model completes using that answer.
func TestRealBridgeCodexQuestion(t *testing.T) {
	command := bridgeE2ECommand(t)
	codex := e2eBinary(t, "ICODE_E2E_CODEX", "codex")
	cfg := deepSeekConfig(t, provider.Codex)
	argv := []string{codex, "-c", "features.default_mode_request_user_input=true"}
	env := newRealBridgeEnv(t, "codex", argv, &cfg, command)
	created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)

	turnID, err := env.service.PromptChat(context.Background(), created.ID,
		"Use the request_user_input tool to ask me which word to reply with, offering exactly two options: OK and NO. "+
			"After I answer, reply with exactly the word I chose. Do not use any other tool.")
	if err != nil {
		t.Fatal(err)
	}
	request, err := env.awaitRequest(created.ID, "question", "pending", 90*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		snapshot, err := env.service.Get(context.Background(), created.ID)
		if err == nil && snapshot.Activity.State == activity.StateWaiting &&
			snapshot.Activity.AttentionKind != nil && *snapshot.Activity.AttentionKind == activity.AttentionQuestion {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("question attention was not raised: %+v, %v", snapshot.Activity, err)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err := env.service.RespondChatQuestion(context.Background(), created.ID, request.RequestID, []string{"NO"}); err != nil {
		t.Fatal(err)
	}
	if _, err := env.awaitRequest(created.ID, "question", "answered", 10*time.Second); err != nil {
		t.Fatal(err)
	}
	turn, err := env.awaitTurn(created.ID, turnID, 120*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if turn.State != "completed" {
		t.Fatalf("question turn = %+v", turn)
	}
	if _, err := env.awaitMessage(created.ID, "NO", 10*time.Second); err != nil {
		t.Fatal(err)
	}
}

// TestRealBridgeCodexCancel cancels a real streaming turn and verifies the
// session remains usable afterwards.
func TestRealBridgeCodexCancel(t *testing.T) {
	command := bridgeE2ECommand(t)
	codex := e2eBinary(t, "ICODE_E2E_CODEX", "codex")
	cfg := deepSeekConfig(t, provider.Codex)
	env := newRealBridgeEnv(t, "codex", []string{codex}, &cfg, command)
	created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)

	turnID, err := env.service.PromptChat(context.Background(), created.ID,
		"Write at least 1500 words about distributed systems. Do not use tools.")
	if err != nil {
		t.Fatal(err)
	}
	if err := env.awaitTurnState(created.ID, turnID, "streaming", 60*time.Second); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Second)
	if err := env.service.CancelChatTurn(context.Background(), created.ID, turnID); err != nil {
		t.Fatal(err)
	}
	turn, err := env.awaitTurn(created.ID, turnID, 90*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if turn.State != "cancelled" {
		t.Fatalf("cancelled turn = %+v", turn)
	}
	env.promptAndComplete(t, created.ID, "Reply with exactly AFTER. Do not use tools.")
}

// TestRealBridgeCodexMultiSession runs three concurrent chats on one bridge
// and verifies each session keeps its own turns and messages.
func TestRealBridgeCodexMultiSession(t *testing.T) {
	command := bridgeE2ECommand(t)
	codex := e2eBinary(t, "ICODE_E2E_CODEX", "codex")
	cfg := deepSeekConfig(t, provider.Codex)
	env := newRealBridgeEnv(t, "codex", []string{codex}, &cfg, command)
	const count = 3
	words := []string{"ALPHA", "BETA", "GAMMA"}
	sessions := make([]session.Snapshot, count)
	for index := range sessions {
		sessions[index] = env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)
	}
	errs := make(chan error, count)
	for index := 0; index < count; index++ {
		go func(index int) {
			ctx := context.Background()
			word := words[index]
			turnID, err := env.service.PromptChat(ctx, sessions[index].ID,
				"Reply with exactly "+word+". Do not use tools.")
			if err != nil {
				errs <- fmt.Errorf("%s prompt: %w", word, err)
				return
			}
			turn, err := env.awaitTurn(sessions[index].ID, turnID, 120*time.Second)
			if err != nil {
				errs <- fmt.Errorf("%s: %w", word, err)
				return
			}
			if turn.State != "completed" {
				errs <- fmt.Errorf("%s turn = %+v", word, turn)
				return
			}
			page, err := env.history(sessions[index].ID)
			if err != nil {
				errs <- fmt.Errorf("%s history: %w", word, err)
				return
			}
			if len(page.Turns) != 1 {
				errs <- fmt.Errorf("%s saw %d turns", word, len(page.Turns))
				return
			}
			found := false
			for _, item := range page.Items {
				if item.Kind != "message.completed" {
					continue
				}
				var payload struct {
					Text string `json:"text"`
				}
				if json.Unmarshal([]byte(item.Payload), &payload) == nil &&
					strings.Contains(strings.ToUpper(payload.Text), word) {
					found = true
				}
			}
			if !found {
				errs <- fmt.Errorf("%s message was not stored in its own session", word)
				return
			}
			errs <- nil
		}(index)
	}
	for index := 0; index < count; index++ {
		if err := <-errs; err != nil {
			t.Error(err)
		}
	}
}

// TestRealBridgeKillAndResume kills the bridge process, verifies the session
// fails with bridge_exited, then resumes on a fresh bridge.
func TestRealBridgeKillAndResume(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("process kill test requires pgrep")
	}
	command := bridgeE2ECommand(t)
	script := copyBridgeScript(t, command[1])
	command = []string{command[0], script}
	codex := e2eBinary(t, "ICODE_E2E_CODEX", "codex")
	cfg := deepSeekConfig(t, provider.Codex)
	env := newRealBridgeEnv(t, "codex", []string{codex}, &cfg, command)
	created := env.create(t, "codex", "prv_e2e", session.ChatPermissionFullAccess)
	env.promptAndComplete(t, created.ID, "Reply with exactly OK. Do not use tools.")

	killBridgeScript(t, script)
	deadline := time.Now().Add(15 * time.Second)
	for {
		snapshot, err := env.service.Get(context.Background(), created.ID)
		if err == nil && snapshot.State == session.StateFailed &&
			snapshot.Error != nil && snapshot.Error.Code == "bridge_exited" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("session did not fail after the bridge was killed: %+v, %v", snapshot, err)
		}
		time.Sleep(100 * time.Millisecond)
	}
	time.Sleep(1200 * time.Millisecond)
	resumeDeadline := time.Now().Add(10 * time.Second)
	for {
		_, err := env.service.Resume(context.Background(), created.ID)
		if err == nil {
			break
		}
		if !strings.Contains(err.Error(), "backoff") || time.Now().After(resumeDeadline) {
			t.Fatalf("resume after bridge exit: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}
	env.promptAndComplete(t, created.ID, "Reply with exactly RESUMED. Do not use tools.")
}

func copyBridgeScript(t *testing.T, script string) string {
	t.Helper()
	data, err := os.ReadFile(script)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "icode-bridge-e2e.mjs")
	if err := os.WriteFile(path, data, 0o700); err != nil {
		t.Fatal(err)
	}
	return path
}

func killBridgeScript(t *testing.T, script string) {
	t.Helper()
	out, err := exec.Command("pgrep", "-f", script).Output()
	if err != nil {
		t.Fatalf("could not find the bridge process: %v", err)
	}
	killed := 0
	for _, field := range strings.Fields(string(out)) {
		pid, err := strconv.Atoi(field)
		if err != nil {
			continue
		}
		process, err := os.FindProcess(pid)
		if err != nil {
			continue
		}
		if process.Kill() == nil {
			killed++
		}
	}
	if killed == 0 {
		t.Fatal("no bridge process was killed")
	}
}
