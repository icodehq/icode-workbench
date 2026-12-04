package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func newAuthClient() *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar}
}

func requestJSON(t *testing.T, client *http.Client, server *httptest.Server, method, path string, body any, headers map[string]string) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

func csrfFor(t *testing.T, client *http.Client, server *httptest.Server) string {
	t.Helper()
	u, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	for _, cookie := range client.Jar.Cookies(u) {
		if cookie.Name == csrfCookieName {
			return cookie.Value
		}
	}
	return ""
}

type authResponse struct {
	User               userJSON `json:"user"`
	MustChangePassword bool     `json:"mustChangePassword"`
}

func setupAdmin(t *testing.T, app *Server, server *httptest.Server) (*http.Client, authResponse) {
	t.Helper()
	app.passworder = testPasswordHasher()
	client := newAuthClient()
	status, body := requestJSON(t, client, server, http.MethodPost, "/v1/auth/setup",
		map[string]string{
			"name": "Admin", "username": "admin",
			"password": "correct horse battery staple",
		}, map[string]string{"Authorization": "Bearer admin_test"})
	if status != http.StatusOK {
		t.Fatalf("setup = %d %s", status, body)
	}
	var result authResponse
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	return client, result
}

func TestAuthSetupLoginUsersAndCSRF(t *testing.T) {
	app, server, _ := newTestServer(t)
	client := newAuthClient()
	status, body := requestJSON(t, client, server, http.MethodGet, "/v1/auth/status", nil, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"setupRequired":true`) {
		t.Fatalf("status = %d %s", status, body)
	}
	status, body = requestJSON(t, client, server, http.MethodPost, "/v1/auth/setup",
		map[string]string{
			"name": "Admin", "username": "admin",
			"password": "correct horse battery staple",
		}, map[string]string{"Authorization": "Bearer wrong"})
	if status != http.StatusUnauthorized {
		t.Fatalf("wrong setup token = %d %s", status, body)
	}

	adminClient, admin := setupAdmin(t, app, server)
	if admin.User.Role != "admin" || admin.User.Username != "admin" {
		t.Fatalf("admin = %+v", admin)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodGet, "/v1/auth/status", nil, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"authenticated":true`) {
		t.Fatalf("status after setup = %d %s", status, body)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodGet, "/v1/auth/me", nil, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"admin"`) {
		t.Fatalf("me = %d %s", status, body)
	}
	status, body = requestJSON(t, newAuthClient(), server, http.MethodPost, "/v1/auth/setup",
		map[string]string{"name": "Two", "username": "two", "password": "correct horse battery staple"},
		map[string]string{"Authorization": "Bearer admin_test"})
	if status != http.StatusConflict {
		t.Fatalf("second setup = %d %s", status, body)
	}

	// Admin session can create users, but only with CSRF.
	status, body = requestJSON(t, adminClient, server, http.MethodPost, "/v1/users",
		map[string]string{
			"name": "Member", "username": "member",
			"password": "temporary password", "role": "member",
		}, nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), "csrf_invalid") {
		t.Fatalf("create without csrf = %d %s", status, body)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodPost, "/v1/users",
		map[string]string{
			"name": "Member", "username": "member",
			"password": "temporary password", "role": "member",
		}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusOK {
		t.Fatalf("create user = %d %s", status, body)
	}
	var created authResponse
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	if !created.User.MustChangePassword || created.User.Role != "member" {
		t.Fatalf("created = %+v", created)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodPost, "/v1/users",
		map[string]string{
			"name": "Duplicate", "username": "MEMBER",
			"password": "temporary password", "role": "member",
		}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusConflict || !strings.Contains(string(body), "username_taken") {
		t.Fatalf("duplicate username = %d %s", status, body)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodGet, "/v1/users", nil, nil)
	if status != http.StatusOK || !strings.Contains(string(body), "member") {
		t.Fatalf("users = %d %s", status, body)
	}

	memberClient := newAuthClient()
	status, body = requestJSON(t, memberClient, server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "MEMBER", "password": "temporary password"}, nil)
	if status != http.StatusOK {
		t.Fatalf("member login = %d %s", status, body)
	}
	var member authResponse
	if err := json.Unmarshal(body, &member); err != nil {
		t.Fatal(err)
	}
	if !member.MustChangePassword || member.User.Role != "member" {
		t.Fatalf("member login response = %+v", member)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/hosts", nil, nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), "password_change_required") {
		t.Fatalf("forced change gate = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodPatch, "/v1/auth/password",
		map[string]string{
			"currentPassword": "temporary password",
			"newPassword":     "a much better member password",
		}, map[string]string{csrfHeaderName: csrfFor(t, memberClient, server)})
	if status != http.StatusOK {
		t.Fatalf("change password = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/hosts", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("member hosts = %d %s", status, body)
	}

	// Admin bearer remains a break-glass credential and skips CSRF.
	status, body = adminDo(t, server, http.MethodGet, "/v1/hosts", nil)
	if status != http.StatusOK {
		t.Fatalf("admin bearer hosts = %d %s", status, body)
	}

	status, body = requestJSON(t, memberClient, server, http.MethodPost, "/v1/auth/logout", nil,
		map[string]string{csrfHeaderName: csrfFor(t, memberClient, server)})
	if status != http.StatusOK {
		t.Fatalf("logout = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/auth/me", nil, nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("me after logout = %d %s", status, body)
	}
}

func TestMemberPermissionsAndPasswordReset(t *testing.T) {
	app, server, _ := newTestServer(t)
	adminClient, _ := setupAdmin(t, app, server)
	status, body := requestJSON(t, adminClient, server, http.MethodPost, "/v1/users",
		map[string]string{
			"name": "Member", "username": "member",
			"password": "temporary password", "role": "member",
		}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusOK {
		t.Fatalf("create member = %d %s", status, body)
	}
	var created authResponse
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	memberClient := newAuthClient()
	status, body = requestJSON(t, memberClient, server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "member", "password": "temporary password"}, nil)
	if status != http.StatusOK {
		t.Fatalf("member login = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodPatch, "/v1/auth/password",
		map[string]string{
			"currentPassword": "temporary password",
			"newPassword":     "a much better member password",
		}, map[string]string{csrfHeaderName: csrfFor(t, memberClient, server)})
	if status != http.StatusOK {
		t.Fatalf("member password = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/users", nil, nil)
	if status != http.StatusForbidden {
		t.Fatalf("member users = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/providers", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("member providers = %d %s", status, body)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodPost,
		"/v1/users/"+created.User.ID+"/reset-password",
		map[string]string{"password": "another temporary password"},
		map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusOK {
		t.Fatalf("reset password = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/hosts", nil, nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("old session after reset = %d %s", status, body)
	}
	status, body = requestJSON(t, newAuthClient(), server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "member", "password": "another temporary password"}, nil)
	if status != http.StatusOK || !strings.Contains(string(body), `"mustChangePassword":true`) {
		t.Fatalf("login after reset = %d %s", status, body)
	}
}

func TestLastAdminAndDisabledUser(t *testing.T) {
	app, server, _ := newTestServer(t)
	adminClient, admin := setupAdmin(t, app, server)
	status, body := requestJSON(t, adminClient, server, http.MethodPatch, "/v1/users/"+admin.User.ID,
		map[string]string{"role": "member"}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusConflict || !strings.Contains(string(body), "last_admin") {
		t.Fatalf("demote last admin = %d %s", status, body)
	}

	status, body = requestJSON(t, adminClient, server, http.MethodPost, "/v1/users",
		map[string]string{
			"name": "Member", "username": "member",
			"password": "temporary password", "role": "member",
		}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusOK {
		t.Fatalf("create member = %d %s", status, body)
	}
	var created authResponse
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	memberClient := newAuthClient()
	status, body = requestJSON(t, memberClient, server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "member", "password": "temporary password"}, nil)
	if status != http.StatusOK {
		t.Fatalf("member login = %d %s", status, body)
	}
	status, body = requestJSON(t, adminClient, server, http.MethodPatch, "/v1/users/"+created.User.ID,
		map[string]string{"status": "disabled"}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusOK {
		t.Fatalf("disable member = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodGet, "/v1/auth/me", nil, nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("disabled session = %d %s", status, body)
	}
	status, body = requestJSON(t, newAuthClient(), server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "member", "password": "temporary password"}, nil)
	if status != http.StatusForbidden || !strings.Contains(string(body), "account_disabled") {
		t.Fatalf("disabled login = %d %s", status, body)
	}
}

func TestLoginRateLimit(t *testing.T) {
	app, server, _ := newTestServer(t)
	adminClient, _ := setupAdmin(t, app, server)
	_ = adminClient
	client := newAuthClient()
	for i := 0; i < 5; i++ {
		status, body := requestJSON(t, client, server, http.MethodPost, "/v1/auth/login",
			map[string]string{"username": "missing", "password": "wrong password"}, nil)
		if status != http.StatusUnauthorized {
			t.Fatalf("attempt %d = %d %s", i, status, body)
		}
	}
	status, body := requestJSON(t, client, server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "missing", "password": "wrong password"}, nil)
	if status != http.StatusTooManyRequests {
		t.Fatalf("rate limit = %d %s", status, body)
	}
}

func TestMemberCannotCreateUnattendedSession(t *testing.T) {
	app, server, _ := newTestServer(t)
	adminClient, _ := setupAdmin(t, app, server)
	status, body := requestJSON(t, adminClient, server, http.MethodPost, "/v1/users",
		map[string]string{
			"name": "Member", "username": "member",
			"password": "temporary password", "role": "member",
		}, map[string]string{csrfHeaderName: csrfFor(t, adminClient, server)})
	if status != http.StatusOK {
		t.Fatalf("create member = %d %s", status, body)
	}
	memberClient := newAuthClient()
	status, body = requestJSON(t, memberClient, server, http.MethodPost, "/v1/auth/login",
		map[string]string{"username": "member", "password": "temporary password"}, nil)
	if status != http.StatusOK {
		t.Fatalf("member login = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodPatch, "/v1/auth/password",
		map[string]string{
			"currentPassword": "temporary password",
			"newPassword":     "a much better member password",
		}, map[string]string{csrfHeaderName: csrfFor(t, memberClient, server)})
	if status != http.StatusOK {
		t.Fatalf("member password = %d %s", status, body)
	}
	status, body = requestJSON(t, memberClient, server, http.MethodPost,
		"/v1/hosts/host_test/worktrees/wt_test/sessions",
		map[string]any{
			"harness": "claude", "providerId": "prv_test", "approvalMode": "unattended",
		}, map[string]string{csrfHeaderName: csrfFor(t, memberClient, server)})
	if status != http.StatusForbidden || !strings.Contains(string(body), "admin role required") {
		t.Fatalf("member unattended create = %d %s", status, body)
	}
}

func TestAuthSessionExpiry(t *testing.T) {
	app, server, _ := newTestServer(t)
	now := time.Now().UTC()
	app.opts.Now = func() time.Time { return now }
	app.opts.SessionTTL = time.Minute
	app.opts.SessionIdleTTL = time.Hour
	adminClient, _ := setupAdmin(t, app, server)
	status, body := requestJSON(t, adminClient, server, http.MethodGet, "/v1/auth/me", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("me = %d %s", status, body)
	}
	now = now.Add(2 * time.Minute)
	status, body = requestJSON(t, adminClient, server, http.MethodGet, "/v1/auth/me", nil, nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("expired me = %d %s", status, body)
	}
}
