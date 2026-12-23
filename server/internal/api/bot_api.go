package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (s *Server) handleBotsList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.BotListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBotList, struct{}{}, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleBotGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.BotIDParams{BotID: r.PathValue("botId")}
	var result protocol.BotSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodBotGet, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": result})
}

func (s *Server) handleBotCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.BotCreateParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if params.ProviderID != "" {
		cfg, err := s.providers.Get(r.Context(), params.ProviderID)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		if string(cfg.Harness) != params.Harness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid, "provider harness does not match the bot harness")
			return
		}
		conn.Grant(params.ProviderID)
	}
	var result protocol.BotSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodBotCreate, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": result})
}

func (s *Server) handleBotUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.BotUpdateParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params.BotID = r.PathValue("botId")
	if params.ProviderID != nil && *params.ProviderID != "" {
		harness := ""
		if params.Harness != nil {
			harness = *params.Harness
		} else {
			var current protocol.BotSnapshot
			if err := s.callHost(r.Context(), conn, protocol.MethodBotGet,
				protocol.BotIDParams{BotID: params.BotID}, &current, 15*time.Second); err != nil {
				writeMappedError(w, r, err)
				return
			}
			harness = current.Harness
		}
		cfg, err := s.providers.Get(r.Context(), *params.ProviderID)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		if string(cfg.Harness) != harness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid, "provider harness does not match the bot harness")
			return
		}
		conn.Grant(*params.ProviderID)
	}
	var result protocol.BotSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodBotUpdate, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bot": result})
}

func (s *Server) handleBotDelete(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.BotIDParams{BotID: r.PathValue("botId")}
	var result protocol.BotDeleteResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBotDelete, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.cleanupDeletedBot(r.PathValue("hostId"), params.BotID)
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleBotChats(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.BotIDParams{BotID: r.PathValue("botId")}
	var result protocol.BotChatsResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBotChats, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// grantBotProvider makes sure a Bot chat can resolve its configured provider
// after an API or host reconnect.
func (s *Server) grantBotProvider(ctx context.Context, conn *HostConn, botID string) error {
	var bot protocol.BotSnapshot
	if err := s.callHost(ctx, conn, protocol.MethodBotGet, protocol.BotIDParams{BotID: botID}, &bot, 15*time.Second); err != nil {
		return err
	}
	if bot.ProviderID != "" {
		conn.Grant(bot.ProviderID)
	}
	return nil
}

func (s *Server) handleBotChatHome(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	botID := r.PathValue("botId")
	if err := s.grantBotProvider(r.Context(), conn, botID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBotChatHome,
		protocol.BotIDParams{BotID: botID}, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleBotChatCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	botID := r.PathValue("botId")
	title := ""
	if r.Body != nil {
		var body struct {
			Title string `json:"title"`
		}
		if err := decodeJSON(r, &body); err != nil && !errors.Is(err, errRequestBodyEmpty) {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
			return
		}
		title = body.Title
	}
	if err := s.grantBotProvider(r.Context(), conn, botID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	var result protocol.SessionLaunchResult
	params := protocol.BotChatCreateParams{BotID: botID, Title: title}
	if err := s.callHost(r.Context(), conn, protocol.MethodBotChatCreate, params, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}
