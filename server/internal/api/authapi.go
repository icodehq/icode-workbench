package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type userJSON struct {
	ID                 string     `json:"id"`
	Name               string     `json:"name"`
	Username           string     `json:"username"`
	Role               string     `json:"role"`
	Status             string     `json:"status"`
	MustChangePassword bool       `json:"mustChangePassword"`
	CreatedAt          time.Time  `json:"createdAt"`
	UpdatedAt          time.Time  `json:"updatedAt"`
	LastLoginAt        *time.Time `json:"lastLoginAt"`
}

func toUserJSON(user User) userJSON {
	out := userJSON{
		ID: user.ID, Name: user.Name, Username: user.Username, Role: user.Role,
		Status: user.Status, MustChangePassword: user.MustChangePassword,
		CreatedAt: time.UnixMilli(user.CreatedAt).UTC(),
		UpdatedAt: time.UnixMilli(user.UpdatedAt).UTC(),
	}
	if user.LastLoginAt != nil {
		value := time.UnixMilli(*user.LastLoginAt).UTC()
		out.LastLoginAt = &value
	}
	return out
}

var usernamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{2,31}$`)

func normalizeUsername(value string) (string, error) {
	username := strings.ToLower(strings.TrimSpace(value))
	if !usernamePattern.MatchString(username) {
		return "", fmt.Errorf("%w: username must be 3-32 characters using letters, digits, dots, underscores, or dashes", ErrInvalidUsername)
	}
	return username, nil
}

func validateName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if len([]rune(name)) < 1 || len([]rune(name)) > 80 {
		return "", fmt.Errorf("%w: name must be 1-80 characters", ErrInvalidPassword)
	}
	return name, nil
}

func (s *Server) issueSession(ctx context.Context, userID string) (AuthSession, string, string, error) {
	session, rawToken, rawCSRF := s.newAuthSession(userID)
	if err := s.auth.insertSession(ctx, session); err != nil {
		return AuthSession{}, "", "", err
	}
	return session, rawToken, rawCSRF, nil
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	count, err := s.auth.countUsers(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	identity, ok, err := s.authenticateSession(r)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	response := map[string]any{
		"setupRequired": count == 0,
		"authenticated": ok,
	}
	if ok {
		response["user"] = toUserJSON(identity.User)
		response["mustChangePassword"] = identity.User.MustChangePassword
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleAuthSetup(w http.ResponseWriter, r *http.Request) {
	count, err := s.auth.countUsers(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if count > 0 {
		writeAPIError(w, r, http.StatusConflict, "setup_complete", "setup is already complete")
		return
	}
	setupLimitKey := "setup:" + clientIP(r)
	if wait, allowed := s.limiter.allow(setupLimitKey, 10); !allowed {
		writeRateLimited(w, r, wait)
		return
	}
	if !s.validAdmin(r) {
		s.limiter.fail(setupLimitKey)
		writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "invalid admin token")
		return
	}
	var body struct {
		Name     string `json:"name"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	name, err := validateName(body.Name)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_password", err.Error())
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
	hash, err := s.passworder.hash(body.Password)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	now := s.nowMillis()
	user := User{
		ID: "usr_" + randomHex(16), Name: name, Username: username,
		PasswordHash: hash, Role: "admin", Status: "active",
		CreatedAt: now, UpdatedAt: now,
	}
	session, rawToken, rawCSRF := s.newAuthSession(user.ID)
	if err := s.auth.createFirstAdmin(r.Context(), user, session); err != nil {
		if errors.Is(err, ErrSetupComplete) {
			writeAPIError(w, r, http.StatusConflict, "setup_complete", "setup is already complete")
			return
		}
		if errors.Is(err, ErrUsernameTaken) {
			writeAPIError(w, r, http.StatusConflict, "username_taken", "username is already taken")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	s.limiter.reset(setupLimitKey)
	s.setAuthCookies(w, rawToken, rawCSRF, session.ExpiresAt)
	writeJSON(w, http.StatusOK, map[string]any{"user": toUserJSON(user)})
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	username, err := normalizeUsername(body.Username)
	if err != nil || body.Password == "" {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", "username and password are required")
		return
	}
	ip := clientIP(r)
	userLimitKey := "user:" + username
	ipLimitKey := "ip:" + ip
	if wait, ok := s.limiter.allow(userLimitKey, 5); !ok {
		writeRateLimited(w, r, wait)
		return
	}
	if wait, ok := s.limiter.allow(ipLimitKey, 20); !ok {
		writeRateLimited(w, r, wait)
		return
	}
	user, err := s.auth.userByUsername(r.Context(), username)
	if err != nil {
		if errors.Is(err, ErrUserNotFound) {
			count, countErr := s.auth.countUsers(r.Context())
			if countErr == nil && count == 0 {
				writeAPIError(w, r, http.StatusConflict, "setup_required", "setup is required")
				return
			}
			s.passworder.verifyUnknown(body.Password)
			s.limiter.fail(userLimitKey)
			s.limiter.fail(ipLimitKey)
			writeAPIError(w, r, http.StatusUnauthorized, "invalid_credentials", "invalid username or password")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	ok, needsRehash, err := s.passworder.verify(user.PasswordHash, body.Password)
	if err != nil || !ok {
		s.limiter.fail(userLimitKey)
		s.limiter.fail(ipLimitKey)
		writeAPIError(w, r, http.StatusUnauthorized, "invalid_credentials", "invalid username or password")
		return
	}
	if user.Status != "active" {
		writeAPIError(w, r, http.StatusForbidden, "account_disabled", "account is disabled")
		return
	}
	if needsRehash {
		if hash, hashErr := s.passworder.hash(body.Password); hashErr == nil {
			_ = s.auth.setPasswordAndDeleteSessions(r.Context(), user.ID, hash,
				user.MustChangePassword, s.nowMillis())
		}
	}
	s.limiter.reset(userLimitKey)
	_ = s.auth.markLogin(r.Context(), user.ID, s.nowMillis())
	session, rawToken, rawCSRF, err := s.issueSession(r.Context(), user.ID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.setAuthCookies(w, rawToken, rawCSRF, session.ExpiresAt)
	user.LastLoginAt = pointerInt64(s.nowMillis())
	writeJSON(w, http.StatusOK, map[string]any{
		"user": toUserJSON(user), "mustChangePassword": user.MustChangePassword,
	})
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	identity, ok, err := s.authenticateSession(r)
	if err == nil && ok {
		if csrfErr := s.checkCSRF(r, identity); csrfErr != nil {
			s.writeAuthError(w, r, csrfErr)
			return
		}
		_ = s.auth.deleteSession(r.Context(), identity.SessionID)
	}
	s.clearAuthCookies(w)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	identity, ok := identityFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":               toUserJSON(identity.User),
		"mustChangePassword": identity.User.MustChangePassword,
	})
}

func (s *Server) handleAuthPassword(w http.ResponseWriter, r *http.Request) {
	identity, ok := identityFrom(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
		return
	}
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := validatePassword(body.NewPassword); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}
	if body.NewPassword == body.CurrentPassword {
		writeAPIError(w, r, http.StatusBadRequest, "invalid_password", "new password must differ from the current password")
		return
	}
	okPassword, _, err := s.passworder.verify(identity.User.PasswordHash, body.CurrentPassword)
	if err != nil || !okPassword {
		writeAPIError(w, r, http.StatusUnauthorized, "invalid_credentials", "invalid current password")
		return
	}
	hash, err := s.passworder.hash(body.NewPassword)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	now := s.nowMillis()
	session, rawToken, rawCSRF := s.newAuthSession(identity.User.ID)
	if err := s.auth.changePasswordAndRotate(r.Context(), identity.User.ID, hash, session, now); err != nil {
		if errors.Is(err, ErrUserNotFound) {
			writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	s.setAuthCookies(w, rawToken, rawCSRF, session.ExpiresAt)
	identity.User.MustChangePassword = false
	writeJSON(w, http.StatusOK, map[string]any{
		"user": toUserJSON(identity.User), "mustChangePassword": false,
	})
}

func writeRateLimited(w http.ResponseWriter, r *http.Request, wait time.Duration) {
	seconds := int(wait.Seconds())
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	writeAPIError(w, r, http.StatusTooManyRequests, "rate_limited", "too many login attempts")
}

func clientIP(r *http.Request) string {
	host := r.RemoteAddr
	if index := strings.LastIndex(host, ":"); index > 0 {
		host = host[:index]
	}
	return host
}

func pointerInt64(value int64) *int64 { return &value }
