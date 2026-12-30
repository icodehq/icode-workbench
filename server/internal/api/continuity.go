package api

import (
	"errors"
	"net/http"
	"os"

	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

func (s *Server) continuityEnabled() bool { return s.opts.ContinuityFile != "" }

func (s *Server) handleContinuity(w http.ResponseWriter, r *http.Request) {
	if !s.continuityEnabled() {
		writeJSON(w, http.StatusOK, map[string]any{"continuity": nil, "needsSummary": false})
		return
	}
	state, err := runtime.ReadContinuityFile(s.opts.ContinuityFile)
	if errors.Is(err, os.ErrNotExist) {
		writeJSON(w, http.StatusOK, map[string]any{"continuity": nil, "needsSummary": false})
		return
	}
	if err != nil {
		writeAPIError(w, r, http.StatusInternalServerError, "continuity_unavailable", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"continuity":   state,
		"needsSummary": runtime.NeedsFirstBootSummary(state),
	})
}

func (s *Server) handleContinuitySummaryShown(w http.ResponseWriter, r *http.Request) {
	if !s.continuityEnabled() {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "continuity marker is not configured")
		return
	}
	state, err := runtime.MarkContinuitySummaryShownFile(s.opts.ContinuityFile)
	if err != nil {
		writeAPIError(w, r, http.StatusInternalServerError, "continuity_unavailable", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"continuity": state, "needsSummary": runtime.NeedsFirstBootSummary(state)})
}

func (s *Server) handleContinuityAck(w http.ResponseWriter, r *http.Request) {
	if !s.continuityEnabled() {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "continuity marker is not configured")
		return
	}
	state, err := runtime.AcknowledgeContinuityFile(s.opts.ContinuityFile)
	if err != nil {
		writeAPIError(w, r, http.StatusInternalServerError, "continuity_unavailable", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"continuity": state, "needsSummary": runtime.NeedsFirstBootSummary(state)})
}
