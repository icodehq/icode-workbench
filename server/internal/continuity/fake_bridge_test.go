//go:build !windows

package continuity_test

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

// TestRuntimeHelperBridge is the in-test stdio bridge used by the runtime E2E
// tests. It speaks the real bridgewire JSON-RPC protocol and is spawned by
// icodelet/sessiond exactly like icode-bridge.mjs.
func TestRuntimeHelperBridge(t *testing.T) {
	if os.Getenv("GO_WANT_RUNTIME_BRIDGE") != "1" {
		return
	}
	runRuntimeHelperBridge()
	os.Exit(0)
}

func runRuntimeHelperBridge() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	write := func(value any) {
		data, _ := json.Marshal(value)
		fmt.Fprintln(os.Stdout, string(data))
	}
	seq := uint64(0)
	event := func(sessionID, turnID, kind string, data any) {
		seq++
		write(map[string]any{
			"jsonrpc": "2.0", "method": "event",
			"params": map[string]any{
				"sessionId": sessionID, "seq": seq, "type": kind,
				"turnId": turnID, "data": data,
			},
		})
	}
	var pendingID string
	var pendingSession, pendingTurn, pendingResult, pendingKind, pendingRequest string
	for scanner.Scan() {
		var frame map[string]any
		if json.Unmarshal(scanner.Bytes(), &frame) != nil {
			continue
		}
		method, _ := frame["method"].(string)
		id := frame["id"]
		params, _ := frame["params"].(map[string]any)
		sessionID, _ := params["sessionId"].(string)
		switch method {
		case "initialize":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"bridgeVersion": "test", "protocol": 1,
				"adapters": []any{map[string]any{
					"harness": "pi", "adapterVersion": "test",
					"capabilities":          map[string]any{"prompt": true, "cancel": true, "permissions": true, "questions": true, "resume": true, "instructions": true},
					"permissionModes":       []string{"ask", "full-access"},
					"permissionModeControl": "adapter",
				}},
			}})
		case "session.create", "session.resume":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"sessionId": sessionID, "providerHandle": "handle-1",
				"capabilities": map[string]any{"prompt": true},
			}})
			event(sessionID, "", "session.status", map[string]any{"state": "active", "providerHandle": "handle-1"})
		case "session.prompt":
			turnID, _ := params["turnId"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"turnId": turnID}})
			event(sessionID, turnID, "turn.started", map[string]any{})
			input, _ := params["input"].(map[string]any)
			text, _ := input["text"].(string)
			lower := strings.ToLower(text)
			switch {
			case strings.Contains(lower, "permission"):
				pendingID = "bridge:perm"
				pendingSession, pendingTurn, pendingResult, pendingKind, pendingRequest = sessionID, turnID, "APPROVED", "permission.resolved", "perm-1"
				write(map[string]any{"jsonrpc": "2.0", "id": pendingID, "method": "permission.request", "params": map[string]any{
					"sessionId": sessionID, "requestId": "perm-1", "turnId": turnID, "title": "Allow?",
				}})
			case strings.Contains(lower, "question"):
				pendingID = "bridge:question"
				pendingSession, pendingTurn, pendingResult, pendingKind, pendingRequest = sessionID, turnID, "ANSWERED", "question.resolved", "q-1"
				write(map[string]any{"jsonrpc": "2.0", "id": pendingID, "method": "question.request", "params": map[string]any{
					"sessionId": sessionID, "requestId": "q-1", "turnId": turnID, "title": "Choose?",
					"options": []any{map[string]any{"label": "A"}, map[string]any{"label": "B"}},
				}})
			default:
				event(sessionID, turnID, "message.completed", map[string]any{"messageId": "msg-" + turnID, "text": "OK:" + text})
				event(sessionID, turnID, "turn.completed", map[string]any{"stopReason": "end_turn"})
			}
		case "session.setPermissionMode":
			mode, _ := params["mode"].(string)
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"mode": mode, "applied": true}})
		case "turn.cancel", "session.close":
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		default:
			if pendingID != "" && id == pendingID {
				resolvedData := map[string]any{"requestId": pendingRequest}
				if pendingKind == "permission.resolved" {
					resolvedData["decision"] = "allow"
				} else {
					resolvedData["answers"] = []string{"A"}
				}
				event(pendingSession, pendingTurn, pendingKind, resolvedData)
				event(pendingSession, pendingTurn, "message.completed", map[string]any{"messageId": "msg-done", "text": pendingResult})
				event(pendingSession, pendingTurn, "turn.completed", map[string]any{"stopReason": "end_turn"})
				pendingID = ""
			}
		}
	}
}
