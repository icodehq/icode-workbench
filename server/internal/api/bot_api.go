package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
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
	if params.ManageBots != nil {
		resolved := params.ManageBots.Resolve(protocol.DefaultBotManageBots())
		params.ManageBots = &resolved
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
	needsCurrent := params.Harness != nil || params.ProviderID != nil || params.ConfirmHarnessSwitch || params.ManageBots != nil
	var current protocol.BotSnapshot
	if needsCurrent {
		if err := s.callHost(r.Context(), conn, protocol.MethodBotGet,
			protocol.BotIDParams{BotID: params.BotID}, &current, 15*time.Second); err != nil {
			writeMappedError(w, r, err)
			return
		}
	}
	if params.ManageBots != nil {
		base := protocol.DefaultBotManageBots()
		if current.ManageBots != nil {
			base = *current.ManageBots
		}
		resolved := params.ManageBots.Resolve(base)
		if resolved.MaxSubBots < 0 || resolved.MaxSubBots > 20 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "maxSubBots must be between 0 and 20")
			return
		}
		if resolved.MaxDepth < 0 || resolved.MaxDepth > 1 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "maxDepth must be between 0 and 1")
			return
		}
		params.ManageBots = &resolved
	}
	harnessIn := ""
	if params.Harness != nil {
		harnessIn = strings.TrimSpace(*params.Harness)
		params.Harness = &harnessIn
	}
	effectiveHarness := current.Harness
	if params.Harness != nil {
		effectiveHarness = harnessIn
	}
	harnessChanged := params.Harness != nil && harnessIn != current.Harness
	if params.ProviderID != nil && strings.TrimSpace(*params.ProviderID) != "" {
		providerID := strings.TrimSpace(*params.ProviderID)
		cfg, err := s.providers.Get(r.Context(), providerID)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		if string(cfg.Harness) != effectiveHarness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid,
				fmt.Sprintf("provider %q does not match agent %q; choose a matching provider in Bot settings", providerID, effectiveHarness))
			return
		}
		conn.Grant(providerID)
	} else if harnessChanged && params.ProviderID == nil && current.ProviderID != "" {
		cfg, err := s.providers.Get(r.Context(), current.ProviderID)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid,
				fmt.Sprintf("provider %q is unavailable; choose a matching provider in Bot settings", current.ProviderID))
			return
		}
		if string(cfg.Harness) != effectiveHarness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid,
				fmt.Sprintf("provider %q does not match agent %q; choose a matching provider in Bot settings", current.ProviderID, effectiveHarness))
			return
		}
		// The host re-validates providers on switch; allow it to resolve the
		// retained provider just like an explicitly supplied one.
		conn.Grant(current.ProviderID)
	}
	if harnessChanged && params.ConfirmHarnessSwitch {
		var result protocol.BotUpdateResult
		if err := s.callHost(r.Context(), conn, protocol.MethodBotUpdateSwitch, params, &result, 30*time.Second); err != nil {
			var rpc *protocol.RPCError
			if errors.As(err, &rpc) && rpc.Code == protocol.CodeMethodNotFound {
				writeMappedError(w, r, protocol.Errorf(protocol.ErrHostUnsupported,
					"update this host to switch a bot's agent while keeping its chats"))
				return
			}
			writeMappedError(w, r, err)
			return
		}
		// A confirmed harness switch can also carry identity edits; keep room
		// member snapshots and historical turn avatars in sync.
		if s.groups != nil {
			s.groups.syncBotProfile(r.Context(), r.PathValue("hostId"), result.Bot)
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	if harnessChanged && !params.ConfirmHarnessSwitch {
		// Older hosts only implement bot.update, which replaces the Bot row
		// without touching existing chats. Reject the unconfirmed switch before
		// calling it so an active chat can never silently diverge.
		var chats protocol.BotChatsResult
		if err := s.callHost(r.Context(), conn, protocol.MethodBotChats,
			protocol.BotIDParams{BotID: params.BotID}, &chats, 15*time.Second); err != nil {
			writeMappedError(w, r, err)
			return
		}
		if len(chats.Sessions) > 0 {
			writeAPIError(w, r, http.StatusConflict, protocol.ErrBotHarnessConfirmRequired,
				"this bot has an active chat; confirm switching the agent to archive it and start a new chat")
			return
		}
	}
	params.ConfirmHarnessSwitch = false
	var result protocol.BotSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodBotUpdate, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if s.groups != nil {
		s.groups.syncBotProfile(r.Context(), r.PathValue("hostId"), result)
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

func (s *Server) handleBotChatFresh(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	botID := r.PathValue("botId")
	var bot protocol.BotSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: botID}, &bot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if bot.ProviderID != "" {
		cfg, err := s.providers.Get(r.Context(), bot.ProviderID)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid,
				fmt.Sprintf("provider %q is unavailable; choose a matching provider in Bot settings", bot.ProviderID))
			return
		}
		if string(cfg.Harness) != bot.Harness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid,
				fmt.Sprintf("provider %q does not match agent %q; choose a matching provider in Bot settings", bot.ProviderID, bot.Harness))
			return
		}
		conn.Grant(bot.ProviderID)
	}
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBotChatFresh,
		protocol.BotIDParams{BotID: botID}, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}
