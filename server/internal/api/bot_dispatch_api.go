package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (s *Server) handleBotCLIRepos(w http.ResponseWriter, r *http.Request) {
	hosts, err := s.dispatches.repoList(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hosts": hosts})
}

func (s *Server) handleBotCLIWorkersList(w http.ResponseWriter, r *http.Request) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	workers, err := s.dispatches.list(r.Context(), auth.HostID, auth.BotID, limit)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"workers": workers})
}

func (s *Server) handleBotCLIWorkerGet(w http.ResponseWriter, r *http.Request) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	_, snap, err := s.dispatches.getScoped(r.Context(), auth.HostID, auth.BotID, r.PathValue("workerId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}

func (s *Server) handleBotCLIWorkerStart(w http.ResponseWriter, r *http.Request) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	var input workerStartInput
	if err := decodeJSON(r, &input); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.dispatches.start(r.Context(), auth, input)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}

func (s *Server) handleBotCLIWorkerSend(w http.ResponseWriter, r *http.Request) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	var body struct {
		Prompt string `json:"prompt"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.dispatches.send(r.Context(), auth.HostID, auth.BotID, r.PathValue("workerId"), body.Prompt)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}

func (s *Server) handleBotCLIWorkerStop(w http.ResponseWriter, r *http.Request) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	snap, err := s.dispatches.stop(r.Context(), auth.HostID, auth.BotID, r.PathValue("workerId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}

func (s *Server) handleBotCLIWorkerCleanup(w http.ResponseWriter, r *http.Request) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	deleteBranch, err := decodeWorkerCleanupBody(r)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, warnings, err := s.dispatches.cleanupWithWarnings(r.Context(), auth.HostID, auth.BotID,
		r.PathValue("workerId"), deleteBranch)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeWorkerCleanupResponse(w, snap, warnings)
}

func (s *Server) handleBotWorkers(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	workers, err := s.dispatches.list(r.Context(), r.PathValue("hostId"), r.PathValue("botId"), limit)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"workers": workers})
}

func (s *Server) handleBotWorkerStop(w http.ResponseWriter, r *http.Request) {
	snap, err := s.dispatches.stop(r.Context(), r.PathValue("hostId"), r.PathValue("botId"), r.PathValue("workerId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}

type workerCleanupResponse struct {
	Worker   WorkerSnapshot `json:"worker"`
	Warnings []string       `json:"warnings,omitempty"`
}

func decodeWorkerCleanupBody(r *http.Request) (bool, error) {
	var body struct {
		DeleteBranch bool `json:"deleteBranch"`
	}
	if err := decodeJSON(r, &body); err != nil && !errors.Is(err, errRequestBodyEmpty) {
		return false, err
	}
	return body.DeleteBranch, nil
}

func writeWorkerCleanupResponse(w http.ResponseWriter, snap WorkerSnapshot, warnings []string) {
	writeJSON(w, http.StatusOK, workerCleanupResponse{Worker: snap, Warnings: warnings})
}

func (s *Server) handleBotWorkerCleanup(w http.ResponseWriter, r *http.Request) {
	deleteBranch, err := decodeWorkerCleanupBody(r)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, warnings, err := s.dispatches.cleanupWithWarnings(r.Context(), r.PathValue("hostId"),
		r.PathValue("botId"), r.PathValue("workerId"), deleteBranch)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeWorkerCleanupResponse(w, snap, warnings)
}

// cleanupDeletedBot stops active workers before their tracking rows disappear.
// It runs on a background budget so a client disconnect cannot leave workers
// running forever without their Bot.
func (s *Server) cleanupDeletedBot(hostID, botID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	s.dispatches.cleanupBot(ctx, hostID, botID)
	s.groups.cleanupBot(ctx, hostID, botID)
}

func (s *Server) cleanupRevokedHost(hostID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	s.dispatches.cleanupHost(ctx, hostID)
	s.groups.cleanupHost(ctx, hostID)
	_ = s.store.revokeBotCLITokensForHost(context.Background(), hostID, s.opts.Now().UTC())
}

func (s *Server) handleBotWorkerRespond(w http.ResponseWriter, r *http.Request) {
	var body workerRespondInput
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	snap, err := s.dispatches.respondUser(r.Context(), r.PathValue("hostId"), r.PathValue("botId"), r.PathValue("workerId"), body)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}

func (s *Server) handleBotCLIWorkerAnswer(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIWorkerAction(w, r, "answer")
}

func (s *Server) handleBotCLIWorkerApprove(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIWorkerAction(w, r, "approve")
}

func (s *Server) handleBotCLIWorkerDeny(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIWorkerAction(w, r, "deny")
}

func (s *Server) handleBotCLIWorkerDefer(w http.ResponseWriter, r *http.Request) {
	s.handleBotCLIWorkerAction(w, r, "defer")
}

func (s *Server) handleBotCLIWorkerAction(w http.ResponseWriter, r *http.Request, action string) {
	auth, ok := botCLIAuthFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing bot identity")
		return
	}
	var body struct {
		RequestID string `json:"requestId"`
		Answer    string `json:"answer"`
		Reason    string `json:"reason"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	decision := ""
	if action == "approve" {
		decision = "allow"
	} else if action == "deny" {
		decision = "deny"
	}
	snap, err := s.dispatches.respondBotCLI(r.Context(), auth, r.PathValue("workerId"), action, body.RequestID, body.Answer, decision, body.Reason)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worker": snap})
}
