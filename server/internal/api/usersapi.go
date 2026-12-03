package api

import (
	"errors"
	"net/http"
)

func (s *Server) handleUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.auth.listUsers(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	out := make([]userJSON, 0, len(users))
	for _, user := range users {
		out = append(out, toUserJSON(user))
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out})
}

func (s *Server) handleUserCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name     string `json:"name"`
		Username string `json:"username"`
		Password string `json:"password"`
		Role     string `json:"role"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	name, err := validateName(body.Name)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	username, err := normalizeUsername(body.Username)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := validatePassword(body.Password); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}
	role := body.Role
	if role == "" {
		role = "member"
	}
	if role != "admin" && role != "member" {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", "role must be admin or member")
		return
	}
	hash, err := s.passworder.hash(body.Password)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	now := s.nowMillis()
	user := User{
		ID: "usr_" + randomHex(16), Name: name, Username: username,
		PasswordHash: hash, Role: role, Status: "active", MustChangePassword: true,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := s.auth.insertUser(r.Context(), user); err != nil {
		if errors.Is(err, ErrUsernameTaken) {
			writeAPIError(w, r, http.StatusConflict, "username_taken", "username is already taken")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": toUserJSON(user)})
}

func (s *Server) handleUserPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name   *string `json:"name"`
		Role   *string `json:"role"`
		Status *string `json:"status"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Name == nil && body.Role == nil && body.Status == nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", "no fields to update")
		return
	}
	if body.Name != nil {
		name, err := validateName(*body.Name)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		body.Name = &name
	}
	if body.Role != nil && *body.Role != "admin" && *body.Role != "member" {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", "role must be admin or member")
		return
	}
	if body.Status != nil && *body.Status != "active" && *body.Status != "disabled" {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", "status must be active or disabled")
		return
	}
	user, err := s.auth.updateUserFields(r.Context(), r.PathValue("id"), UserPatch{
		Name: body.Name, Role: body.Role, Status: body.Status,
	}, s.nowMillis())
	if err != nil {
		switch {
		case errors.Is(err, ErrUserNotFound):
			writeAPIError(w, r, http.StatusNotFound, "user_not_found", "user not found")
		case errors.Is(err, ErrLastAdmin):
			writeAPIError(w, r, http.StatusConflict, "last_admin", "cannot remove the last active admin")
		default:
			writeMappedError(w, r, err)
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": toUserJSON(user)})
}

func (s *Server) handleUserResetPassword(w http.ResponseWriter, r *http.Request) {
	identity, ok := identityFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
		return
	}
	id := r.PathValue("id")
	if id == identity.User.ID {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", "use the account password endpoint to change your own password")
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := validatePassword(body.Password); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}
	hash, err := s.passworder.hash(body.Password)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if err := s.auth.setPasswordAndDeleteSessions(r.Context(), id, hash, true, s.nowMillis()); err != nil {
		if errors.Is(err, ErrUserNotFound) {
			writeAPIError(w, r, http.StatusNotFound, "user_not_found", "user not found")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	user, err := s.auth.userByID(r.Context(), id)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": toUserJSON(user)})
}
