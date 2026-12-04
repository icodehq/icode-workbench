package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/approval"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/webui"
)

const maxRequestBody = 1 << 20

func (s *Server) routes() {
	s.mux.HandleFunc("GET /v1/health", s.handleHealth)
	s.mux.HandleFunc("POST /v1/hosts/enroll", s.handleEnroll)
	s.mux.HandleFunc("GET /v1/host/connect", s.handleHostConnect)

	s.mux.HandleFunc("GET /v1/auth/status", s.handleAuthStatus)
	s.mux.HandleFunc("POST /v1/auth/setup", s.handleAuthSetup)
	s.mux.HandleFunc("POST /v1/auth/login", s.handleAuthLogin)
	s.mux.HandleFunc("POST /v1/auth/logout", s.handleAuthLogout)
	s.mux.HandleFunc("GET /v1/auth/me", s.webSession(s.handleAuthMe))
	s.mux.HandleFunc("PATCH /v1/auth/password", s.webSession(s.handleAuthPassword))

	s.mux.HandleFunc("GET /v1/hosts", s.user(s.handleHosts))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}", s.user(s.handleHost))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}", s.admin(s.handleHostPatch))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}", s.admin(s.handleHostRevoke))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/overview", s.user(s.handleOverview))
	s.mux.HandleFunc("GET /v1/enrollment-tokens", s.admin(s.handleEnrollmentTokens))
	s.mux.HandleFunc("POST /v1/enrollment-tokens", s.admin(s.handleEnrollmentTokenCreate))
	s.mux.HandleFunc("DELETE /v1/enrollment-tokens/{id}", s.admin(s.handleEnrollmentTokenDelete))

	s.mux.HandleFunc("GET /v1/providers", s.user(s.handleProviders))
	s.mux.HandleFunc("POST /v1/providers", s.admin(s.handleProviderCreate))
	s.mux.HandleFunc("GET /v1/providers/{id}", s.user(s.handleProvider))
	s.mux.HandleFunc("PATCH /v1/providers/{id}", s.admin(s.handleProviderPatch))
	s.mux.HandleFunc("DELETE /v1/providers/{id}", s.admin(s.handleProviderDelete))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/providers/{providerId}/probe", s.admin(s.handleProviderProbe))

	s.mux.HandleFunc("POST /v1/hosts/{hostId}/fs/browse", s.user(s.handleFSBrowse))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos", s.user(s.handleRepos))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos/inspect", s.user(s.handleRepoInspect))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos/credentialPersist", s.user(s.handleRepoCredentialPersist))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/status", s.user(s.handleSSHStatus))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/generate", s.user(s.handleSSHGenerate))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/test", s.user(s.handleSSHTest))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/trust", s.user(s.handleSSHTrust))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos", s.user(s.handleRepoCreate))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos/{repoId}", s.user(s.handleRepoGet))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/repos/{repoId}", s.user(s.handleRepoUpdate))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/repos/{repoId}", s.user(s.handleRepoRemove))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos/{repoId}/branches", s.user(s.handleBranches))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos/{repoId}/worktrees", s.user(s.handleWorktrees))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos/{repoId}/worktrees", s.user(s.handleWorktreeCreate))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}", s.user(s.handleWorktreeGet))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/removalPreview", s.user(s.handleWorktreePreview))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/worktrees/{worktreeId}", s.user(s.handleWorktreeRemove))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/sessions", s.user(s.handleSessionCreate))

	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions", s.user(s.handleSessions))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}", s.user(s.handleSessionGet))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/sessions/{sessionId}", s.user(s.handleSessionUpdate))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/read", s.user(s.handleSessionRead))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/stop", s.user(s.handleSessionStop))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/resume", s.user(s.handleSessionResume))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/restart", s.user(s.handleSessionRestart))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/sessions/{sessionId}", s.user(s.handleSessionRemove))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/harnesses", s.user(s.handleHarnesses))

	s.mux.HandleFunc("GET /v1/users", s.admin(s.handleUsers))
	s.mux.HandleFunc("POST /v1/users", s.admin(s.handleUserCreate))
	s.mux.HandleFunc("PATCH /v1/users/{id}", s.admin(s.handleUserPatch))
	s.mux.HandleFunc("POST /v1/users/{id}/reset-password", s.admin(s.handleUserResetPassword))

	s.mux.HandleFunc("POST /v1/ws-tickets", s.user(s.handleWSTicket))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/events", s.handleEventsWS)
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repo-operations/ws", s.handleRepoOperationsWS)
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/terminal", s.handleTerminalWS)
	s.mux.HandleFunc("/v1", s.handleAPINotFound)
	s.mux.HandleFunc("/v1/", s.handleAPINotFound)
	s.mux.Handle("/", webui.Handler())
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": protocol.Version})
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	writeAPIError(w, r, http.StatusNotFound, "not_found", "not found")
}

func (s *Server) handleEnroll(w http.ResponseWriter, r *http.Request) {
	var body struct {
		EnrollmentToken string `json:"enrollmentToken"`
		Name            string `json:"name"`
		Platform        string `json:"platform"`
		Arch            string `json:"arch"`
		Version         string `json:"version"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	host, token, err := s.hosts.Enroll(r.Context(), body.EnrollmentToken, body.Name, body.Platform, body.Arch, body.Version)
	if err != nil {
		status, code, message := mapAPIError(err)
		writeAPIError(w, r, status, code, message)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hostId": host.ID, "hostToken": token})
}

func (s *Server) handleHosts(w http.ResponseWriter, r *http.Request) {
	hosts, err := s.hosts.List(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hosts": hosts})
}

func (s *Server) handleHost(w http.ResponseWriter, r *http.Request) {
	host, err := s.hosts.Get(r.Context(), r.PathValue("hostId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"host": host})
}

func (s *Server) handleHostPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	host, err := s.hosts.UpdateName(r.Context(), r.PathValue("hostId"), body.Name)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"host": host})
}

func (s *Server) handleHostRevoke(w http.ResponseWriter, r *http.Request) {
	if err := s.hosts.Revoke(r.Context(), r.PathValue("hostId")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleEnrollmentTokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.hosts.ListEnrollmentTokens(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
}

func (s *Server) handleEnrollmentTokenCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label string `json:"label"`
		TTL   int    `json:"ttlSeconds"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
			return
		}
	}
	ttl := time.Duration(body.TTL) * time.Second
	token, raw, err := s.hosts.CreateEnrollmentToken(r.Context(), body.Label, ttl)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": token.ID, "label": token.Label, "expiresAt": token.ExpiresAt, "token": raw,
	})
}

func (s *Server) handleEnrollmentTokenDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.hosts.DeleteEnrollmentToken(r.Context(), r.PathValue("id")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type providerCreateRequest struct {
	Harness   provider.Harness `json:"harness"`
	Name      string           `json:"name"`
	BaseURL   string           `json:"baseUrl"`
	Model     string           `json:"model"`
	AuthStyle string           `json:"authStyle"`
	APIKey    string           `json:"apiKey"`
}

type providerPatchRequest struct {
	Harness   *provider.Harness `json:"harness"`
	Name      *string           `json:"name"`
	BaseURL   *string           `json:"baseUrl"`
	Model     *string           `json:"model"`
	AuthStyle *string           `json:"authStyle"`
	APIKey    *string           `json:"apiKey"`
}

func (s *Server) handleProviders(w http.ResponseWriter, r *http.Request) {
	providers, err := s.providers.List(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"providers": providers})
}

func (s *Server) handleProviderCreate(w http.ResponseWriter, r *http.Request) {
	var body providerCreateRequest
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	meta, err := s.providers.Create(r.Context(), ProviderInput{
		Harness: body.Harness, Name: body.Name, BaseURL: body.BaseURL,
		Model: body.Model, AuthStyle: body.AuthStyle, APIKey: body.APIKey,
	})
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": meta})
}

func (s *Server) handleProvider(w http.ResponseWriter, r *http.Request) {
	meta, err := s.providers.Metadata(r.Context(), r.PathValue("id"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": meta})
}

func (s *Server) handleProviderPatch(w http.ResponseWriter, r *http.Request) {
	var body providerPatchRequest
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	meta, err := s.providers.Update(r.Context(), r.PathValue("id"), ProviderPatch{
		Harness: body.Harness, Name: body.Name, BaseURL: body.BaseURL,
		Model: body.Model, AuthStyle: body.AuthStyle, APIKey: body.APIKey,
	})
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": meta})
}

func (s *Server) handleProviderDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.providers.Delete(r.Context(), r.PathValue("id")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) hostConn(w http.ResponseWriter, r *http.Request) (*HostConn, bool) {
	conn, ok := s.hosts.Connection(r.PathValue("hostId"))
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return nil, false
	}
	return conn, true
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.WorkspaceOverview
	if err := s.callHost(r.Context(), conn, protocol.MethodHostOverview, nil, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepos(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.RepoListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoList, nil, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFSBrowse(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FsBrowseParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if len(params.Path) > 4096 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is too long")
		return
	}
	var result protocol.FsBrowseResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFSBrowse, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepoInspect(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.RepoInspectParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if params.Path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	var result protocol.RepoInspection
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoInspect, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepoCredentialPersist(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.RepoCredentialPersistParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result protocol.RepoCredentialPersistResult
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoCredentialPersist,
		params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSSHStatus(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHStatus, 15*time.Second)
}

func (s *Server) handleSSHGenerate(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHGenerate, 30*time.Second)
}

func (s *Server) handleSSHTest(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHTest, 60*time.Second)
}

func (s *Server) handleSSHTrust(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHTrust, 30*time.Second)
}

func (s *Server) sshCall(w http.ResponseWriter, r *http.Request, method string, timeout time.Duration) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params map[string]any
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result json.RawMessage
	if err := s.callHost(r.Context(), conn, method, params, &result, timeout); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if len(result) == 0 {
		result = json.RawMessage("{}")
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(result)
}

func (s *Server) handleRepoCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.RepoAddParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result protocol.RepoSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoAdd, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repo": result})
}

func (s *Server) handleRepoGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.RepoSnapshot
	params := protocol.RepoIDParams{RepoID: r.PathValue("repoId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoGet, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repo": result})
}

func (s *Server) handleRepoRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.RepoIDParams{RepoID: r.PathValue("repoId")}
	var result protocol.RepoRemoveResult
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoRemove, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepoUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result protocol.RepoSnapshot
	params := protocol.RepoUpdateParams{RepoID: r.PathValue("repoId"), Name: body.Name}
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoUpdate, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repo": result})
}

func (s *Server) handleBranches(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.BranchListParams{RepoID: r.PathValue("repoId")}
	var result protocol.BranchListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBranchList, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktrees(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.WorktreeListParams{RepoID: r.PathValue("repoId")}
	var result protocol.WorktreeListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktreeCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Branch  string `json:"branch"`
		BaseRef string `json:"baseRef"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
			return
		}
	}
	params := protocol.WorktreeAddParams{
		RepoID: r.PathValue("repoId"), Branch: body.Branch, BaseRef: body.BaseRef,
	}
	var result protocol.WorktreeSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeAdd, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worktree": result})
}

func (s *Server) handleWorktreeGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.WorktreeSnapshot
	params := protocol.WorktreeIDParams{WorktreeID: r.PathValue("worktreeId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeGet, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worktree": result})
}

func (s *Server) handleWorktreePreview(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.WorktreeRemovalPreview
	params := protocol.WorktreeIDParams{WorktreeID: r.PathValue("worktreeId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreePreviewRemoval, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktreeRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	deleteBranch, _ := strconv.ParseBool(r.URL.Query().Get("deleteBranch"))
	params := protocol.WorktreeRemoveParams{
		WorktreeID: r.PathValue("worktreeId"), DeleteBranch: deleteBranch,
	}
	var result protocol.RemoveWorktreeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeRemove, params, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": result})
}

func (s *Server) handleSessions(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionListParams{WorktreeID: r.URL.Query().Get("worktreeId")}
	var result protocol.SessionListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionCreate(w http.ResponseWriter, r *http.Request) {
	var params protocol.SessionCreateParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	params.ApprovalMode = approval.Normalize(params.ApprovalMode)
	if !approval.Valid(params.ApprovalMode) {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "unknown approval mode")
		return
	}
	if params.ApprovalMode == approval.ModeUnattended {
		identity, ok := identityFrom(r.Context())
		if !ok || identity.User.Role != "admin" {
			writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
				"admin role required to start a session without prompts")
			return
		}
		if !approval.Supports(params.Harness) {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
				"this harness does not support starting without prompts")
			return
		}
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	cfg, err := s.providers.Get(r.Context(), params.ProviderID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if string(cfg.Harness) != params.Harness {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid, "provider harness does not match the session harness")
		return
	}
	conn.Grant(params.ProviderID)
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionCreate, params, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var snapshot protocol.SessionSnapshot
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionGet, params, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) handleSessionUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Title string `json:"title"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionUpdateParams{SessionID: r.PathValue("sessionId"), Title: body.Title}
	var snapshot protocol.SessionSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionUpdate, params, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) handleSessionRead(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.SessionReadResult
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionRead, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleared": result.Cleared})
}

func (s *Server) handleSessionStop(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var snapshot protocol.SessionSnapshot
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionStop, params, &snapshot, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) relaunch(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	sessionID := r.PathValue("sessionId")
	var snapshot protocol.SessionSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionGet,
		protocol.SessionIDParams{SessionID: sessionID}, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if snapshot.ApprovalMode == approval.ModeUnattended {
		identity, ok := identityFrom(r.Context())
		if !ok || identity.User.Role != "admin" {
			writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
				"admin role required to restart or resume a session without prompts")
			return
		}
	}
	conn.Grant(snapshot.ProviderID)
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, method, protocol.SessionIDParams{SessionID: sessionID}, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionResume(w http.ResponseWriter, r *http.Request) {
	s.relaunch(w, r, protocol.MethodSessionResume)
}

func (s *Server) handleSessionRestart(w http.ResponseWriter, r *http.Request) {
	s.relaunch(w, r, protocol.MethodSessionRestart)
}

func (s *Server) handleSessionRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	var result protocol.RemoveSessionResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionRemove, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": result})
}

func (s *Server) handleHarnesses(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.HarnessListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodHarnessList, nil, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleProviderProbe(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	providerID := r.PathValue("providerId")
	if _, err := s.providers.Metadata(r.Context(), providerID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	conn.Grant(providerID)
	var result protocol.ProviderProbeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodProviderProbe,
		protocol.ProviderProbeParams{ProviderID: providerID}, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWSTicket(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Purpose   string `json:"purpose"`
		HostID    string `json:"hostId"`
		SessionID string `json:"sessionId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if !s.hosts.IsOnline(body.HostID) {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return
	}
	token, expires, err := s.tickets.Issue(body.Purpose, body.HostID, body.SessionID)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ticket": token, "expiresAt": expires})
}

func (s *Server) callHost(ctx context.Context, conn *HostConn, method string, params, result any, timeout time.Duration) error {
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return conn.Call(callCtx, method, params, result)
}

func decodeJSON(r *http.Request, value any) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBody+1))
	if err != nil {
		return err
	}
	if len(data) > maxRequestBody {
		return fmt.Errorf("request body exceeds %d bytes", maxRequestBody)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return fmt.Errorf("request body is empty")
	}
	if err := json.Unmarshal(data, value); err != nil {
		return fmt.Errorf("invalid JSON: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeMappedError(w http.ResponseWriter, r *http.Request, err error) {
	status, code, message := mapAPIError(err)
	writeAPIError(w, r, status, code, message)
}

func writeAPIError(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]any{
			"code":      code,
			"message":   message,
			"requestId": randomHex(8),
		},
	})
}

func mapAPIError(err error) (int, string, string) {
	var rpc *protocol.RPCError
	if errors.As(err, &rpc) {
		code := protocol.ErrInternal
		if rpc.Data != nil && rpc.Data.Code != "" {
			code = rpc.Data.Code
		}
		return statusForCode(code), code, rpc.Message
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return http.StatusGatewayTimeout, protocol.ErrHostTimeout, "host request timed out"
	}
	if errors.Is(err, ErrNotFound) {
		return http.StatusNotFound, "not_found", "not found"
	}
	if errors.Is(err, ErrInvalidEnrollment) {
		return http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid enrollment token"
	}
	switch {
	case errors.Is(err, ErrInvalidCredentials):
		return http.StatusUnauthorized, protocol.ErrInvalidCredentials, "invalid credentials"
	case errors.Is(err, ErrAccountDisabled):
		return http.StatusForbidden, protocol.ErrAccountDisabled, "account is disabled"
	case errors.Is(err, ErrPasswordChangeRequired):
		return http.StatusForbidden, protocol.ErrPasswordChangeRequired, "password change is required"
	case errors.Is(err, ErrCSRF):
		return http.StatusForbidden, protocol.ErrCSRFInvalid, "invalid csrf token"
	case errors.Is(err, ErrSetupComplete):
		return http.StatusConflict, protocol.ErrSetupComplete, "setup is already complete"
	case errors.Is(err, ErrLastAdmin):
		return http.StatusConflict, protocol.ErrLastAdmin, "cannot remove the last active admin"
	case errors.Is(err, ErrUsernameTaken):
		return http.StatusConflict, protocol.ErrUsernameTaken, "username is already taken"
	case errors.Is(err, ErrUserNotFound):
		return http.StatusNotFound, protocol.ErrUserNotFound, "user not found"
	case errors.Is(err, ErrInvalidPassword):
		return http.StatusBadRequest, protocol.ErrInvalidPassword, err.Error()
	}
	var configErr *provider.ConfigError
	if errors.As(err, &configErr) || errors.Is(err, provider.ErrInvalidConfig) {
		return http.StatusBadRequest, protocol.ErrProviderInvalid, err.Error()
	}
	var optionsErr *provider.OptionsError
	if errors.As(err, &optionsErr) {
		return http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error()
	}
	return http.StatusInternalServerError, protocol.ErrInternal, "internal error"
}

func statusForCode(code string) int {
	switch code {
	case protocol.ErrUnauthorized, protocol.ErrInvalidCredentials:
		return http.StatusUnauthorized
	case protocol.ErrForbidden, protocol.ErrAccountDisabled,
		protocol.ErrPasswordChangeRequired, protocol.ErrCSRFInvalid:
		return http.StatusForbidden
	case protocol.ErrHostOffline:
		return http.StatusServiceUnavailable
	case protocol.ErrHostTimeout:
		return http.StatusGatewayTimeout
	case protocol.ErrHostBusy, protocol.ErrAPIBusy, protocol.ErrHostCapacity:
		return http.StatusServiceUnavailable
	case protocol.ErrRateLimited:
		return http.StatusTooManyRequests
	case protocol.ErrSessionNotFound, protocol.ErrProviderNotFound,
		protocol.ErrRepoNotFound, protocol.ErrWorktreeNotFound,
		protocol.ErrPathNotFound, protocol.ErrOperationNotFound, protocol.ErrUserNotFound:
		return http.StatusNotFound
	case protocol.ErrSessionLive, protocol.ErrSessionStarting, protocol.ErrSessionNotLive,
		protocol.ErrTerminalUnavailable, protocol.ErrStaleIncarnation, protocol.ErrInputLeaseHeld,
		protocol.ErrRepoExists, protocol.ErrWorktreeHasSessions, protocol.ErrWorktreePrimary,
		protocol.ErrWorktreeLocked, protocol.ErrWorktreeNotReady, protocol.ErrWorktreeInconsistent,
		protocol.ErrBranchExists, protocol.ErrSetupRequired, protocol.ErrSetupComplete,
		protocol.ErrLastAdmin, protocol.ErrUsernameTaken, protocol.ErrRepoNotReady,
		protocol.ErrCloneDestinationExists, protocol.ErrCloneBusy,
		protocol.ErrCredentialExpired, protocol.ErrRepoHasSessions:
		return http.StatusConflict
	case protocol.ErrProviderInvalid, protocol.ErrInvalidRequest, protocol.ErrUnsupportedVersion,
		protocol.ErrRepoEmpty, protocol.ErrRepoBare, protocol.ErrRepoDetached,
		protocol.ErrRepoNotPrimary, protocol.ErrRepoNotGit, protocol.ErrBranchNotFound,
		protocol.ErrNotDirectory, protocol.ErrInvalidPassword,
		protocol.ErrGitIdentityMissing, protocol.ErrGitAuthRequired,
		protocol.ErrCloneInvalidName:
		return http.StatusBadRequest
	case protocol.ErrLaunchFailed, protocol.ErrWorktreeRemoveFailed, protocol.ErrTrustFailed,
		protocol.ErrGitInitFailed, protocol.ErrGitCommitFailed,
		protocol.ErrSSHHostKeyUnknown, protocol.ErrSSHTrustFailed,
		protocol.ErrCredentialPersist:
		return http.StatusUnprocessableEntity
	case protocol.ErrRepoUnavailable, protocol.ErrGitNetworkFailed, protocol.ErrGitProxyFailed,
		protocol.ErrSSHUnavailable:
		return http.StatusServiceUnavailable
	case protocol.ErrInternal:
		return http.StatusInternalServerError
	default:
		return http.StatusBadGateway
	}
}
