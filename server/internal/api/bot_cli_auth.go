package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	botCLITokenPrefix = "bcl_"
	botCLITokenTTL    = 30 * 24 * time.Hour
)

type botCLITokenClaims struct {
	Version   int    `json:"v"`
	TokenID   string `json:"id"`
	HostID    string `json:"h"`
	BotID     string `json:"b"`
	ChatID    string `json:"c"`
	ExpiresAt int64  `json:"e"`
}

type botCLIAuth struct {
	TokenID string
	HostID  string
	BotID   string
	ChatID  string
}

type botCLIContextKey struct{}

func botCLIAuthFrom(ctx context.Context) (botCLIAuth, bool) {
	value, ok := ctx.Value(botCLIContextKey{}).(botCLIAuth)
	return value, ok
}

func (s *Server) botCLISigningKey() []byte {
	mac := hmac.New(sha256.New, s.keyring.key)
	_, _ = mac.Write([]byte("icode-api/bot-cli/v1"))
	return mac.Sum(nil)
}

func (s *Server) signBotCLIClaims(claims botCLITokenClaims) (string, error) {
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, s.botCLISigningKey())
	_, _ = mac.Write([]byte(encoded))
	signature := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return botCLITokenPrefix + encoded + "." + signature, nil
}

func (s *Server) verifyBotCLIToken(raw string) (botCLITokenClaims, error) {
	fail := func() (botCLITokenClaims, error) {
		return botCLITokenClaims{}, protocol.Errorf(protocol.ErrUnauthorized, "invalid or expired bot token")
	}
	if !strings.HasPrefix(raw, botCLITokenPrefix) {
		return fail()
	}
	rest := strings.TrimPrefix(raw, botCLITokenPrefix)
	encoded, signature, ok := strings.Cut(rest, ".")
	if !ok || encoded == "" || signature == "" {
		return fail()
	}
	provided, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil {
		return fail()
	}
	mac := hmac.New(sha256.New, s.botCLISigningKey())
	_, _ = mac.Write([]byte(encoded))
	if !hmac.Equal(provided, mac.Sum(nil)) {
		return fail()
	}
	payload, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return fail()
	}
	var claims botCLITokenClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return fail()
	}
	if claims.Version != 1 || claims.TokenID == "" || claims.HostID == "" || claims.BotID == "" || claims.ChatID == "" {
		return fail()
	}
	if claims.ExpiresAt <= s.nowMillis() {
		return fail()
	}
	return claims, nil
}

func (s *Server) mintBotCLIToken(ctx context.Context, hostID, botID, chatID string) (protocol.BotCLITokenResult, error) {
	hostID = strings.TrimSpace(hostID)
	botID = strings.TrimSpace(botID)
	chatID = strings.TrimSpace(chatID)
	if hostID == "" || botID == "" || chatID == "" {
		return protocol.BotCLITokenResult{}, protocol.Errorf(protocol.ErrInvalidRequest, "host, bot, and chat are required")
	}
	now := s.opts.Now().UTC()
	expires := now.Add(botCLITokenTTL)
	if err := s.store.revokeBotCLITokensForChat(ctx, hostID, botID, chatID, now); err != nil {
		return protocol.BotCLITokenResult{}, err
	}
	rec := BotCLITokenRecord{
		ID: "bct_" + randomHex(16), HostID: hostID, BotID: botID, ChatID: chatID,
		CreatedAt: now, ExpiresAt: expires,
	}
	if err := s.store.insertBotCLIToken(ctx, rec); err != nil {
		return protocol.BotCLITokenResult{}, err
	}
	token, err := s.signBotCLIClaims(botCLITokenClaims{
		Version: 1, TokenID: rec.ID, HostID: hostID, BotID: botID, ChatID: chatID,
		ExpiresAt: expires.UnixMilli(),
	})
	if err != nil {
		return protocol.BotCLITokenResult{}, err
	}
	return protocol.BotCLITokenResult{Token: token, ExpiresAt: expires}, nil
}

func (s *Server) authenticateBotCLI(r *http.Request) (botCLIAuth, error) {
	raw := bearerToken(r)
	if raw == "" {
		return botCLIAuth{}, protocol.Errorf(protocol.ErrUnauthorized, "missing bot token")
	}
	claims, err := s.verifyBotCLIToken(raw)
	if err != nil {
		return botCLIAuth{}, err
	}
	rec, err := s.store.botCLITokenByID(r.Context(), claims.TokenID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return botCLIAuth{}, protocol.Errorf(protocol.ErrUnauthorized, "invalid or expired bot token")
		}
		return botCLIAuth{}, err
	}
	now := s.nowMillis()
	if rec.RevokedAt != nil || rec.ExpiresAt.UnixMilli() <= now ||
		rec.HostID != claims.HostID || rec.BotID != claims.BotID || rec.ChatID != claims.ChatID {
		return botCLIAuth{}, protocol.Errorf(protocol.ErrUnauthorized, "invalid or expired bot token")
	}
	return botCLIAuth{TokenID: rec.ID, HostID: rec.HostID, BotID: rec.BotID, ChatID: rec.ChatID}, nil
}

func (s *Server) botCLI(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		auth, err := s.authenticateBotCLI(r)
		if err != nil {
			status, code, message := mapAPIError(err)
			if status == http.StatusInternalServerError {
				status, code, message = http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid or expired bot token"
			}
			writeAPIError(w, r, status, code, message)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), botCLIContextKey{}, auth)))
	}
}
