package api

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

var (
	ErrSetupComplete = errors.New("api: setup is already complete")
	ErrUserNotFound  = errors.New("api: user not found")
	ErrUsernameTaken = errors.New("api: username is already taken")
	ErrLastAdmin     = errors.New("api: cannot remove the last active admin")
)

// User is one instance-level account.
type User struct {
	ID                 string
	Name               string
	Username           string
	PasswordHash       string
	Role               string
	Status             string
	MustChangePassword bool
	CreatedAt          int64
	UpdatedAt          int64
	LastLoginAt        *int64
}

// AuthSession is one server-side web login session.
type AuthSession struct {
	ID         string
	UserID     string
	TokenHash  []byte
	CSRFHash   []byte
	CreatedAt  int64
	LastSeenAt int64
	ExpiresAt  int64
}

// UserPatch carries optional admin updates.
type UserPatch struct {
	Name   *string
	Role   *string
	Status *string
}

type authStore struct {
	st  *store
	now func() time.Time
}

func newAuthStore(st *store, now func() time.Time) *authStore {
	return &authStore{st: st, now: now}
}

func (a *authStore) countUsers(ctx context.Context) (int, error) {
	var count int
	if err := a.st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return 0, err
	}
	return count, nil
}

// createFirstAdmin inserts the first user and its session in one transaction.
func (a *authStore) createFirstAdmin(ctx context.Context, user User, session AuthSession) error {
	tx, err := a.st.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return ErrSetupComplete
	}
	if err := insertUserTx(ctx, tx, user); err != nil {
		return err
	}
	if err := insertSessionTx(ctx, tx, session); err != nil {
		return err
	}
	return tx.Commit()
}

func (a *authStore) insertUser(ctx context.Context, user User) error {
	return mapUserError(insertUserTx(ctx, a.st.db, user))
}

func insertUserTx(ctx context.Context, q execer, user User) error {
	_, err := q.ExecContext(ctx, `INSERT INTO users
(id, name, username, password_hash, role, status, must_change_password,
 created_at, updated_at, last_login_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		user.ID, user.Name, user.Username, user.PasswordHash,
		user.Role, user.Status, boolInt(user.MustChangePassword),
		user.CreatedAt, user.UpdatedAt, nullInt64Pointer(user.LastLoginAt))
	return err
}

func (a *authStore) userByUsername(ctx context.Context, username string) (User, error) {
	row := a.st.db.QueryRowContext(ctx, `SELECT
id, name, username, password_hash, role, status, must_change_password,
created_at, updated_at, last_login_at FROM users WHERE username = ?`, username)
	user, err := scanUser(row)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrUserNotFound
	}
	return user, err
}

func (a *authStore) userByID(ctx context.Context, id string) (User, error) {
	row := a.st.db.QueryRowContext(ctx, `SELECT
id, name, username, password_hash, role, status, must_change_password,
created_at, updated_at, last_login_at FROM users WHERE id = ?`, id)
	user, err := scanUser(row)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrUserNotFound
	}
	return user, err
}

func (a *authStore) listUsers(ctx context.Context) ([]User, error) {
	rows, err := a.st.db.QueryContext(ctx, `SELECT
id, name, username, password_hash, role, status, must_change_password,
created_at, updated_at, last_login_at FROM users ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []User
	for rows.Next() {
		user, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, user)
	}
	return out, rows.Err()
}

func (a *authStore) insertSession(ctx context.Context, session AuthSession) error {
	return insertSessionTx(ctx, a.st.db, session)
}

func insertSessionTx(ctx context.Context, q execer, session AuthSession) error {
	_, err := q.ExecContext(ctx, `INSERT INTO auth_sessions
(id, user_id, token_hash, csrf_hash, created_at, last_seen_at, expires_at)
VALUES (?, ?, ?, ?, ?, ?, ?)`,
		session.ID, session.UserID, session.TokenHash, session.CSRFHash,
		session.CreatedAt, session.LastSeenAt, session.ExpiresAt)
	return err
}

func (a *authStore) sessionWithUserByTokenHash(ctx context.Context, tokenHash []byte) (AuthSession, User, error) {
	row := a.st.db.QueryRowContext(ctx, `SELECT
s.id, s.user_id, s.token_hash, s.csrf_hash, s.created_at, s.last_seen_at, s.expires_at,
u.id, u.name, u.username, u.password_hash, u.role, u.status,
u.must_change_password, u.created_at, u.updated_at, u.last_login_at
FROM auth_sessions s JOIN users u ON u.id = s.user_id
WHERE s.token_hash = ?`, tokenHash)
	var (
		session    AuthSession
		user       User
		mustChange int
		lastLogin  sql.NullInt64
	)
	if err := row.Scan(
		&session.ID, &session.UserID, &session.TokenHash, &session.CSRFHash,
		&session.CreatedAt, &session.LastSeenAt, &session.ExpiresAt,
		&user.ID, &user.Name, &user.Username, &user.PasswordHash,
		&user.Role, &user.Status, &mustChange, &user.CreatedAt, &user.UpdatedAt,
		&lastLogin,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return AuthSession{}, User{}, ErrUserNotFound
		}
		return AuthSession{}, User{}, err
	}
	user.MustChangePassword = mustChange != 0
	if lastLogin.Valid {
		value := lastLogin.Int64
		user.LastLoginAt = &value
	}
	return session, user, nil
}

func (a *authStore) touchSession(ctx context.Context, id string, lastSeen int64) error {
	_, err := a.st.db.ExecContext(ctx, `UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?`, lastSeen, id)
	return err
}

func (a *authStore) deleteSession(ctx context.Context, id string) error {
	_, err := a.st.db.ExecContext(ctx, `DELETE FROM auth_sessions WHERE id = ?`, id)
	return err
}

func (a *authStore) deleteUserSessions(ctx context.Context, userID string) error {
	_, err := a.st.db.ExecContext(ctx, `DELETE FROM auth_sessions WHERE user_id = ?`, userID)
	return err
}

func (a *authStore) deleteExpiredSessions(ctx context.Context, now int64) error {
	_, err := a.st.db.ExecContext(ctx, `DELETE FROM auth_sessions WHERE expires_at <= ?`, now)
	return err
}

func (a *authStore) markLogin(ctx context.Context, id string, now int64) error {
	_, err := a.st.db.ExecContext(ctx, `UPDATE users SET last_login_at = ? WHERE id = ?`, now, id)
	return err
}

// setPasswordAndDeleteSessions updates a password and revokes every session.
func (a *authStore) setPasswordAndDeleteSessions(ctx context.Context, id, hash string, mustChange bool, now int64) error {
	tx, err := a.st.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, `UPDATE users
SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?`,
		hash, boolInt(mustChange), now, id)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return ErrUserNotFound
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM auth_sessions WHERE user_id = ?`, id); err != nil {
		return err
	}
	return tx.Commit()
}

// changePasswordAndRotate updates the password, clears the forced-change flag,
// revokes all sessions, and inserts the new session in one transaction.
func (a *authStore) changePasswordAndRotate(ctx context.Context, id, hash string, session AuthSession, now int64) error {
	tx, err := a.st.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, `UPDATE users
SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`,
		hash, now, id)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return ErrUserNotFound
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM auth_sessions WHERE user_id = ?`, id); err != nil {
		return err
	}
	if err := insertSessionTx(ctx, tx, session); err != nil {
		return err
	}
	return tx.Commit()
}

// updateUserFields applies an admin update, enforcing the last-active-admin
// rule and revoking sessions when a user is disabled.
func (a *authStore) updateUserFields(ctx context.Context, id string, patch UserPatch, now int64) (User, error) {
	tx, err := a.st.db.BeginTx(ctx, nil)
	if err != nil {
		return User{}, err
	}
	defer func() { _ = tx.Rollback() }()
	current, err := scanUser(tx.QueryRowContext(ctx, `SELECT
id, name, username, password_hash, role, status, must_change_password,
created_at, updated_at, last_login_at FROM users WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrUserNotFound
	}
	if err != nil {
		return User{}, err
	}
	name, role, status := current.Name, current.Role, current.Status
	if patch.Name != nil {
		name = strings.TrimSpace(*patch.Name)
	}
	if patch.Role != nil {
		role = *patch.Role
	}
	if patch.Status != nil {
		status = *patch.Status
	}
	if current.Role == "admin" && current.Status == "active" &&
		(role != "admin" || status != "active") {
		var remaining int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users
WHERE role = 'admin' AND status = 'active' AND id <> ?`, id).Scan(&remaining); err != nil {
			return User{}, err
		}
		if remaining == 0 {
			return User{}, ErrLastAdmin
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users
SET name = ?, role = ?, status = ?, updated_at = ? WHERE id = ?`,
		name, role, status, now, id); err != nil {
		return User{}, err
	}
	if status == "disabled" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM auth_sessions WHERE user_id = ?`, id); err != nil {
			return User{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return User{}, err
	}
	return a.userByID(ctx, id)
}

type execer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func scanUser(row rowScanner) (User, error) {
	var (
		user       User
		mustChange int
		lastLogin  sql.NullInt64
	)
	if err := row.Scan(&user.ID, &user.Name, &user.Username,
		&user.PasswordHash, &user.Role, &user.Status, &mustChange,
		&user.CreatedAt, &user.UpdatedAt, &lastLogin); err != nil {
		return User{}, err
	}
	user.MustChangePassword = mustChange != 0
	if lastLogin.Valid {
		value := lastLogin.Int64
		user.LastLoginAt = &value
	}
	return user, nil
}

func mapUserError(err error) error {
	if err == nil {
		return nil
	}
	if strings.Contains(strings.ToLower(err.Error()), "unique constraint failed: users.username") {
		return ErrUsernameTaken
	}
	return err
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func nullInt64Pointer(value *int64) any {
	if value == nil {
		return nil
	}
	return *value
}
