package api

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
	"time"
)

const (
	sessionCookieName = "icode_auth"
	csrfCookieName    = "icode_csrf"
	csrfHeaderName    = "X-CSRF-Token"
)

var (
	errUnauthorized           = errors.New("api: unauthorized")
	ErrInvalidPassword        = errors.New("api: invalid password")
	ErrInvalidUsername        = errors.New("api: invalid username")
	ErrInvalidCredentials     = errors.New("api: invalid credentials")
	ErrAccountDisabled        = errors.New("api: account is disabled")
	ErrPasswordChangeRequired = errors.New("api: password change required")
	ErrCSRF                   = errors.New("api: invalid csrf token")
)

type authIdentity struct {
	User          User
	SessionID     string
	CSRFHash      []byte
	ViaAdminToken bool
}

type authContextKey struct{}

func identityFrom(ctx context.Context) (authIdentity, bool) {
	identity, ok := ctx.Value(authContextKey{}).(authIdentity)
	return identity, ok
}

func (s *Server) nowMillis() int64 { return s.opts.Now().UnixMilli() }

func hashToken(raw string) []byte {
	sum := sha256.Sum256([]byte(raw))
	return sum[:]
}

func (s *Server) sessionTTL() time.Duration {
	if s.opts.SessionTTL > 0 {
		return s.opts.SessionTTL
	}
	return 7 * 24 * time.Hour
}

func (s *Server) sessionIdleTTL() time.Duration {
	if s.opts.SessionIdleTTL > 0 {
		return s.opts.SessionIdleTTL
	}
	return 24 * time.Hour
}

func (s *Server) newAuthSession(userID string) (AuthSession, string, string) {
	now := s.nowMillis()
	expires := now + s.sessionTTL().Milliseconds()
	rawToken := "auth_" + randomHex(32)
	rawCSRF := "csrf_" + randomHex(32)
	return AuthSession{
		ID: "as_" + randomHex(16), UserID: userID,
		TokenHash: hashToken(rawToken), CSRFHash: hashToken(rawCSRF),
		CreatedAt: now, LastSeenAt: now, ExpiresAt: expires,
	}, rawToken, rawCSRF
}

func (s *Server) setAuthCookies(w http.ResponseWriter, rawToken, rawCSRF string, expiresAt int64) {
	maxAge := int((expiresAt - s.nowMillis()) / 1000)
	if maxAge < 1 {
		maxAge = 1
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookieName, Value: rawToken, Path: "/",
		HttpOnly: true, Secure: s.opts.CookieSecure, SameSite: http.SameSiteLaxMode,
		MaxAge: maxAge,
	})
	http.SetCookie(w, &http.Cookie{
		Name: csrfCookieName, Value: rawCSRF, Path: "/",
		HttpOnly: false, Secure: s.opts.CookieSecure, SameSite: http.SameSiteLaxMode,
		MaxAge: maxAge,
	})
	w.Header().Set("Cache-Control", "no-store")
}

func (s *Server) clearAuthCookies(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookieName, Value: "", Path: "/", HttpOnly: true,
		Secure: s.opts.CookieSecure, SameSite: http.SameSiteLaxMode, MaxAge: -1,
	})
	http.SetCookie(w, &http.Cookie{
		Name: csrfCookieName, Value: "", Path: "/", HttpOnly: false,
		Secure: s.opts.CookieSecure, SameSite: http.SameSiteLaxMode, MaxAge: -1,
	})
	w.Header().Set("Cache-Control", "no-store")
}

func (s *Server) authenticate(r *http.Request) (authIdentity, error) {
	if header := r.Header.Get("Authorization"); header != "" {
		if !s.validAdmin(r) {
			return authIdentity{}, errUnauthorized
		}
		return authIdentity{
			User:          User{ID: "admin_token", Name: "Admin token", Role: "admin", Status: "active"},
			ViaAdminToken: true,
		}, nil
	}
	identity, ok, err := s.authenticateSession(r)
	if err != nil {
		return authIdentity{}, err
	}
	if !ok {
		return authIdentity{}, errUnauthorized
	}
	return identity, nil
}

// authenticateSession authenticates only the cookie session. It returns
// ok=false when no session cookie is present.
func (s *Server) authenticateSession(r *http.Request) (authIdentity, bool, error) {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil || cookie.Value == "" {
		return authIdentity{}, false, nil
	}
	session, user, err := s.auth.sessionWithUserByTokenHash(r.Context(), hashToken(cookie.Value))
	if err != nil {
		if errors.Is(err, ErrUserNotFound) {
			return authIdentity{}, false, nil
		}
		return authIdentity{}, false, err
	}
	now := s.nowMillis()
	if session.ExpiresAt <= now ||
		session.LastSeenAt+s.sessionIdleTTL().Milliseconds() <= now ||
		user.Status != "active" {
		_ = s.auth.deleteSession(r.Context(), session.ID)
		return authIdentity{}, false, nil
	}
	if now-session.LastSeenAt >= 60_000 {
		_ = s.auth.touchSession(r.Context(), session.ID, now)
	}
	return authIdentity{
		User: user, SessionID: session.ID, CSRFHash: session.CSRFHash,
	}, true, nil
}

func (s *Server) checkCSRF(r *http.Request, identity authIdentity) error {
	if identity.ViaAdminToken || r.Method == http.MethodGet ||
		r.Method == http.MethodHead || r.Method == http.MethodOptions {
		return nil
	}
	cookie, err := r.Cookie(csrfCookieName)
	if err != nil || cookie.Value == "" {
		return ErrCSRF
	}
	header := r.Header.Get(csrfHeaderName)
	if header == "" || subtle.ConstantTimeCompare([]byte(header), []byte(cookie.Value)) != 1 {
		return ErrCSRF
	}
	if subtle.ConstantTimeCompare(hashToken(header), identity.CSRFHash) != 1 {
		return ErrCSRF
	}
	return nil
}

func (s *Server) user(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		identity, err := s.authenticate(r)
		if err != nil {
			s.writeAuthError(w, r, err)
			return
		}
		if identity.User.MustChangePassword {
			writeAPIError(w, r, http.StatusForbidden,
				"password_change_required", "password change is required")
			return
		}
		if err := s.checkCSRF(r, identity); err != nil {
			s.writeAuthError(w, r, err)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), authContextKey{}, identity)))
	}
}

func (s *Server) admin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		identity, err := s.authenticate(r)
		if err != nil {
			s.writeAuthError(w, r, err)
			return
		}
		if identity.User.Role != "admin" {
			writeAPIError(w, r, http.StatusForbidden, "forbidden", "admin role required")
			return
		}
		if identity.User.MustChangePassword {
			writeAPIError(w, r, http.StatusForbidden,
				"password_change_required", "password change is required")
			return
		}
		if err := s.checkCSRF(r, identity); err != nil {
			s.writeAuthError(w, r, err)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), authContextKey{}, identity)))
	}
}

// webSession accepts cookie sessions only and allows must-change sessions.
func (s *Server) webSession(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		identity, ok, err := s.authenticateSession(r)
		if err != nil {
			s.writeAuthError(w, r, err)
			return
		}
		if !ok {
			writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
			return
		}
		if err := s.checkCSRF(r, identity); err != nil {
			s.writeAuthError(w, r, err)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), authContextKey{}, identity)))
	}
}

func (s *Server) writeAuthError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrCSRF):
		writeAPIError(w, r, http.StatusForbidden, "csrf_invalid", "invalid csrf token")
	case errors.Is(err, ErrAccountDisabled):
		writeAPIError(w, r, http.StatusForbidden, "account_disabled", "account is disabled")
	case errors.Is(err, ErrPasswordChangeRequired):
		writeAPIError(w, r, http.StatusForbidden,
			"password_change_required", "password change is required")
	default:
		writeAPIError(w, r, http.StatusUnauthorized, "unauthorized", "authentication required")
	}
}

func (s *Server) validAdmin(r *http.Request) bool {
	header := r.Header.Get("Authorization")
	const prefix = "Bearer "
	if !strings.HasPrefix(header, prefix) {
		return false
	}
	token := strings.TrimPrefix(header, prefix)
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.adminToken)) == 1
}
