//go:build !windows

package continuity_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

type chatHistory struct {
	Turns []struct {
		TurnID     string `json:"turnId"`
		State      string `json:"state"`
		Prompt     string `json:"prompt"`
		StopReason string `json:"stopReason"`
	} `json:"turns"`
	Items []struct {
		Ordinal int64           `json:"ordinal"`
		TurnID  string          `json:"turnId"`
		Kind    string          `json:"kind"`
		Payload json.RawMessage `json:"payload"`
	} `json:"items"`
	Requests []struct {
		RequestID string `json:"requestId"`
		Kind      string `json:"kind"`
		State     string `json:"state"`
	} `json:"requests"`
	Streaming map[string]any `json:"streaming"`
}

func (e *runtimeEnv) chatHistory(sessionID string) (chatHistory, error) {
	e.t.Helper()
	var history chatHistory
	err := e.api(http.MethodGet, "/v1/hosts/"+e.hostID+"/sessions/"+sessionID+"/chat/history?limit=200", nil, &history)
	return history, err
}

func (e *runtimeEnv) waitChat(sessionID, what string, timeout time.Duration, fn func(chatHistory) bool) chatHistory {
	e.t.Helper()
	deadline := time.Now().Add(timeout)
	var last chatHistory
	var lastErr error
	for time.Now().Before(deadline) {
		h, err := e.chatHistory(sessionID)
		if err == nil {
			last = h
			if fn(h) {
				return h
			}
		} else {
			lastErr = err
		}
		time.Sleep(150 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %s; history=%+v err=%v", what, last, lastErr)
	return last
}

func historyContainsText(h chatHistory, needle string) bool {
	for _, item := range h.Items {
		if strings.Contains(string(item.Payload), needle) {
			return true
		}
	}
	for _, turn := range h.Turns {
		if strings.Contains(turn.Prompt, needle) {
			return true
		}
	}
	return false
}

func historyRequestState(h chatHistory, id string) string {
	for _, req := range h.Requests {
		if req.RequestID == id {
			return req.State
		}
	}
	return ""
}

func TestRuntimeChatContinuityAcrossHandoverAndAPIRestart(t *testing.T) {
	env := startRuntimeWithBridge(t, true)
	env.waitHostOnline()
	worktreeID := env.setupWorktree()
	sessionID := env.createSession(worktreeID, "chat", "pi", map[string]any{"permissionMode": "ask"})
	// Wait until the bridge session is live.
	deadline := time.Now().Add(15 * time.Second)
	for {
		var snap struct {
			Session struct {
				State string `json:"state"`
			} `json:"session"`
		}
		if err := env.api(http.MethodGet, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID, nil, &snap); err == nil && snap.Session.State == "live" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("chat session did not become live")
		}
		time.Sleep(150 * time.Millisecond)
	}
	slotsBefore := env.slotPIDs()
	procsBefore := env.processPIDs()

	// Start a turn that blocks on a permission request.
	var promptResp struct {
		TurnID string `json:"turnId"`
	}
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/prompt",
		map[string]any{"text": "permission please"}, &promptResp); err != nil {
		t.Fatalf("prompt permission: %v", err)
	}
	history := env.waitChat(sessionID, "pending permission request", 10*time.Second, func(h chatHistory) bool {
		return historyRequestState(h, "perm-1") == "pending"
	})
	if len(history.Turns) == 0 || (history.Turns[0].State != "waiting_input" && history.Turns[0].State != "active") {
		t.Fatalf("expected waiting/active turn while permission pending: %+v", history.Turns)
	}

	// Queue a follow-up message while the turn is waiting for approval.
	var queueResp struct {
		QueueID string `json:"queueId"`
	}
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/queue",
		map[string]any{"text": "queued after handover"}, &queueResp); err != nil {
		t.Fatalf("queue message: %v", err)
	}
	if queueResp.QueueID == "" {
		t.Fatal("queue returned empty queueId")
	}
	var queueList struct {
		Queue []struct {
			QueueID string `json:"queueId"`
			Text    string `json:"text"`
		} `json:"queue"`
	}
	if err := env.api(http.MethodGet, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/queue", nil, &queueList); err != nil {
		t.Fatal(err)
	}
	if len(queueList.Queue) != 1 || queueList.Queue[0].Text != "queued after handover" {
		t.Fatalf("queue before handover = %+v", queueList)
	}

	// Handover the host while the turn waits for the user. The bridge and its
	// pending request stay in the session daemon; the new host adopts them.
	out, err := runCLI(t, env.binDir, "handover-host", "--profile-dir", env.profile, "--runtime-root", env.runtime)
	if err != nil {
		t.Fatalf("handover-host: %v\n%s", err, out)
	}
	procsAfter := env.processPIDs()
	if procsAfter["host"] == procsBefore["host"] {
		t.Fatal("host PID did not change")
	}
	env.waitHostOnline()
	if got := env.slotPIDs(); got["0.105.0"] != slotsBefore["0.105.0"] {
		t.Fatalf("daemon slot changed during chat handover: %v -> %v", slotsBefore, got)
	}
	history = env.waitChat(sessionID, "pending permission after handover", 10*time.Second, func(h chatHistory) bool {
		return historyRequestState(h, "perm-1") == "pending" && len(h.Turns) > 0 && (h.Turns[0].State == "waiting_input" || h.Turns[0].State == "active")
	})
	if err := env.api(http.MethodGet, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/queue", nil, &queueList); err != nil {
		t.Fatal(err)
	}
	if len(queueList.Queue) != 1 || queueList.Queue[0].QueueID != queueResp.QueueID {
		t.Fatalf("queue changed across handover: %+v", queueList)
	}

	// Answer the adopted permission request; the in-flight turn completes and
	// the queued prompt is sent automatically.
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/permissions",
		map[string]any{"requestId": "perm-1", "decision": "allow"}, nil); err != nil {
		t.Fatalf("respond permission: %v", err)
	}
	history = env.waitChat(sessionID, "approved turn and queued follow-up", 15*time.Second, func(h chatHistory) bool {
		approved, queued := false, false
		for _, item := range h.Items {
			if strings.Contains(string(item.Payload), "APPROVED") {
				approved = true
			}
			if strings.Contains(string(item.Payload), "OK:queued after handover") {
				queued = true
			}
		}
		return approved && queued && len(h.Turns) >= 2
	})
	if historyRequestState(history, "perm-1") != "answered" {
		t.Fatalf("perm-1 state after respond = %q", historyRequestState(history, "perm-1"))
	}
	// Verify ordinals are unique/ordered and no duplicate item was produced by
	// replay after adoption.
	seenOrdinal := map[int64]bool{}
	approvedCount := 0
	var lastOrdinal int64
	for _, item := range history.Items {
		if seenOrdinal[item.Ordinal] {
			t.Fatalf("duplicate history ordinal %d", item.Ordinal)
		}
		if item.Ordinal < lastOrdinal {
			t.Fatalf("history out of order: %d after %d", item.Ordinal, lastOrdinal)
		}
		lastOrdinal = item.Ordinal
		seenOrdinal[item.Ordinal] = true
		if strings.Contains(string(item.Payload), "APPROVED") {
			approvedCount++
		}
	}
	if approvedCount != 1 {
		t.Fatalf("APPROVED message count = %d, want 1", approvedCount)
	}

	// Start a question turn and restart the API while it is pending.
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/prompt",
		map[string]any{"text": "question please"}, &promptResp); err != nil {
		t.Fatalf("prompt question: %v", err)
	}
	env.waitChat(sessionID, "pending question", 10*time.Second, func(h chatHistory) bool {
		return historyRequestState(h, "q-1") == "pending"
	})
	procsBeforeAPI := env.processPIDs()
	if out, err := runCLI(t, env.binDir, "restart-api", "--profile-dir", env.profile, "--runtime-root", env.runtime); err != nil {
		t.Fatalf("restart-api: %v\n%s", err, out)
	}
	env.waitHostOnline()
	if got := env.processPIDs(); got["api"] == procsBeforeAPI["api"] {
		t.Fatal("API PID did not change")
	}
	if got := env.slotPIDs(); got["0.105.0"] != slotsBefore["0.105.0"] {
		t.Fatalf("daemon slot changed during API restart: %v", got)
	}
	env.waitChat(sessionID, "pending question after API restart", 10*time.Second, func(h chatHistory) bool {
		return historyRequestState(h, "q-1") == "pending"
	})
	if err := env.api(http.MethodPost, "/v1/hosts/"+env.hostID+"/sessions/"+sessionID+"/questions",
		map[string]any{"requestId": "q-1", "answers": []string{"A"}}, nil); err != nil {
		t.Fatalf("respond question: %v", err)
	}
	history = env.waitChat(sessionID, "answered question turn", 15*time.Second, func(h chatHistory) bool {
		for _, item := range h.Items {
			if strings.Contains(string(item.Payload), "ANSWERED") {
				return true
			}
		}
		return false
	})
	if historyRequestState(history, "q-1") != "answered" {
		t.Fatalf("q-1 state = %q", historyRequestState(history, "q-1"))
	}
	_ = fmt.Sprintf
}
