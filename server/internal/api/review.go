package api

import (
	"net/http"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (s *Server) handleReviewList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.ReviewListParams{WorktreeID: r.PathValue("worktreeId")}
	var result protocol.ReviewListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewCreateThread(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		FilePath string `json:"filePath"`
		OldPath  string `json:"oldPath"`
		Side     string `json:"side"`
		Line     int    `json:"line"`
		Excerpt  string `json:"excerpt"`
		Scope    string `json:"scope"`
		Body     string `json:"body"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.ReviewCreateThreadParams{
		WorktreeID: r.PathValue("worktreeId"),
		FilePath:   body.FilePath,
		OldPath:    body.OldPath,
		Side:       body.Side,
		Line:       body.Line,
		Excerpt:    body.Excerpt,
		Scope:      body.Scope,
		Body:       body.Body,
	}
	var result protocol.ReviewThreadResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewCreateThread, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewThreadPatch(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Resolved *bool `json:"resolved"`
	}
	if err := decodeJSON(r, &body); err != nil || body.Resolved == nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "resolved is required")
		return
	}
	params := protocol.ReviewSetResolvedParams{
		WorktreeID: r.PathValue("worktreeId"),
		ThreadID:   r.PathValue("threadId"),
		Resolved:   *body.Resolved,
	}
	var result protocol.ReviewThreadResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewSetResolved, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewThreadDelete(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.ReviewThreadParams{
		WorktreeID: r.PathValue("worktreeId"),
		ThreadID:   r.PathValue("threadId"),
	}
	var result protocol.ReviewThreadDeleteResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewDeleteThread, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewCommentAdd(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Body string `json:"body"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.ReviewAddCommentParams{
		WorktreeID: r.PathValue("worktreeId"),
		ThreadID:   r.PathValue("threadId"),
		Body:       body.Body,
	}
	var result protocol.ReviewThreadResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewAddComment, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewCommentUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Body string `json:"body"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.ReviewUpdateCommentParams{
		WorktreeID: r.PathValue("worktreeId"),
		ThreadID:   r.PathValue("threadId"),
		CommentID:  r.PathValue("commentId"),
		Body:       body.Body,
	}
	var result protocol.ReviewThreadResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewUpdateComment, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewMarkSent(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		CommentIDs []string `json:"commentIds"`
		SessionID  string   `json:"sessionId"`
		Label      string   `json:"label"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.ReviewMarkSentParams{
		WorktreeID: r.PathValue("worktreeId"),
		CommentIDs: body.CommentIDs,
		SessionID:  body.SessionID,
		Label:      body.Label,
	}
	var result protocol.ReviewMarkSentResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewMarkSent, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReviewViewSet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		FilePath string `json:"filePath"`
		DiffHash string `json:"diffHash"`
		Viewed   bool   `json:"viewed"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.ReviewSetViewParams{
		WorktreeID: r.PathValue("worktreeId"),
		FilePath:   body.FilePath,
		DiffHash:   body.DiffHash,
		Viewed:     body.Viewed,
	}
	var result protocol.ReviewSetViewResult
	if err := s.callHost(r.Context(), conn, protocol.MethodReviewSetView, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionTerminalPrompt(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Text   string `json:"text"`
		Submit *bool  `json:"submit"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionTerminalPromptParams{
		SessionID: r.PathValue("sessionId"),
		Text:      body.Text,
		Submit:    body.Submit,
	}
	var result protocol.SessionTerminalPromptResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionTerminalPrompt, params, &result, 45*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}
