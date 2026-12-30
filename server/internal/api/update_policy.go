package api

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// UpdateState mirrors runtime.UpdateState without importing the runtime
// package into the control plane.
type UpdateState struct {
	TargetVersion    string `json:"targetVersion,omitempty"`
	Mandatory        bool   `json:"mandatory,omitempty"`
	Deadline         string `json:"deadline,omitempty"`
	Restricted       bool   `json:"restricted,omitempty"`
	BlockNewSessions bool   `json:"blockNewSessions,omitempty"`
	BlockNewTurns    bool   `json:"blockNewTurns,omitempty"`
	Reason           string `json:"reason,omitempty"`
}

func (s *Server) readUpdateState() (UpdateState, bool) {
	var state UpdateState
	if strings.TrimSpace(s.updateStateFile) == "" {
		return state, false
	}
	data, err := os.ReadFile(s.updateStateFile)
	if err != nil {
		return state, false
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return UpdateState{}, false
	}
	return state, true
}

func (s *Server) updatePolicyMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state, ok := s.readUpdateState()
		if ok && state.Restricted && r.Method != http.MethodGet && r.Method != http.MethodHead {
			path := r.URL.Path
			if s.contextPath != "" && strings.HasPrefix(path, s.contextPath) {
				path = strings.TrimPrefix(path, s.contextPath)
			}
			blocked := false
			if state.BlockNewSessions && isNewSessionRequest(r.Method, path) {
				blocked = true
			}
			if state.BlockNewTurns && isNewTurnRequest(r.Method, path) {
				blocked = true
			}
			if blocked {
				reason := state.Reason
				if reason == "" {
					reason = "update required: new sessions and turns are blocked until iCode is updated"
				}
				writeAPIError(w, r, http.StatusConflict, protocol.ErrUpdateRequired, reason)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func isNewSessionRequest(method, path string) bool {
	if method != http.MethodPost {
		return false
	}
	if strings.HasSuffix(path, "/sessions") && strings.Contains(path, "/worktrees/") {
		return true
	}
	if strings.Contains(path, "/bots/") && (strings.HasSuffix(path, "/chats/home") || strings.HasSuffix(path, "/chats/fresh")) {
		return true
	}
	if strings.HasSuffix(path, "/workers") {
		// Posting to a workers collection starts a new worker session.
		return true
	}
	return false
}

func isNewTurnRequest(method, path string) bool {
	if method != http.MethodPost && method != http.MethodPatch {
		return false
	}
	for _, suffix := range []string{
		"/prompt", "/terminal/prompt", "/queue", "/steer", "/queue/resume",
		"/turns/retry", "/turns/send-now", "/send",
	} {
		if strings.HasSuffix(path, suffix) {
			return true
		}
	}
	if strings.HasPrefix(path, "/v1/groups/") && strings.HasSuffix(path, "/posts") {
		return true
	}
	if strings.Contains(path, "/groups/") && strings.Contains(path, "/turns/") &&
		(strings.HasSuffix(path, "/retry") || strings.HasSuffix(path, "/send-now") || strings.HasSuffix(path, "/steer")) {
		return true
	}
	// Queue card send/resume endpoints.
	if strings.Contains(path, "/queue/") && (strings.HasSuffix(path, "/send") || strings.HasSuffix(path, "/steer")) {
		return true
	}
	return false
}
