package host

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

// originPromptBackend is optional so test backends that only implement the
// base Backend interface keep working; production serviceBackend supports it.
type originPromptBackend interface {
	PromptChatWithOrigin(ctx context.Context, sessionID, text, origin, originRef string) (string, error)
}

type chatActivityBackend interface {
	AppendChatActivity(ctx context.Context, sessionID, originRef string, payload json.RawMessage) error
}

func (a *Agent) handleWorkerStart(ctx context.Context, params []byte) (any, error) {
	var request protocol.WorkerStartParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid worker start request")
	}
	request.RepoID = strings.TrimSpace(request.RepoID)
	request.WorktreeID = strings.TrimSpace(request.WorktreeID)
	request.Branch = strings.TrimSpace(request.Branch)
	request.BaseRef = strings.TrimSpace(request.BaseRef)
	request.Harness = strings.TrimSpace(request.Harness)
	request.Title = strings.TrimSpace(request.Title)
	request.Prompt = strings.TrimSpace(request.Prompt)
	if request.RepoID == "" || request.Harness == "" {
		return nil, protocol.InvalidParamsError("repo and harness are required")
	}
	if request.Title == "" {
		return nil, protocol.InvalidParamsError("worker title is required")
	}
	if request.Prompt == "" {
		return nil, protocol.InvalidParamsError("worker prompt is required")
	}
	if request.WorktreeID != "" && (request.Branch != "" || request.BaseRef != "") {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "worktree cannot be combined with branch or baseRef")
	}
	mode := strings.TrimSpace(request.PermissionMode)
	if mode == "" {
		mode = string(session.ChatPermissionAsk)
	}
	var (
		worktree        workspace.Worktree
		createdWorktree bool
	)
	if request.WorktreeID != "" {
		existing, err := a.backend.Worktree(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		if existing.Kind != hostdata.WorktreeKindManaged {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "worktree must be a managed worktree")
		}
		if existing.RepoID != request.RepoID {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "worktree does not belong to this repository")
		}
		if existing.State != hostdata.WorktreeStateReady {
			return nil, protocol.Errorf(protocol.ErrWorktreeNotReady, "worktree is not ready")
		}
		if _, err := os.Stat(existing.Path); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil, protocol.Errorf(protocol.ErrWorktreeNotReady, "worktree directory is missing")
			}
			return nil, hostRPCError(err)
		}
		worktree = existing
	} else {
		created, err := a.backend.AddWorktree(ctx, workspace.AddWorktreeRequest{
			RepoID: request.RepoID, Branch: request.Branch, BaseRef: request.BaseRef,
			SuggestedBranch: workspace.WorkerBranchBase(request.Title),
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		worktree = created
		createdWorktree = true
	}
	cleanupStarted := func(sessionID string, stopSession bool) {
		if sessionID != "" {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			if stopSession {
				_, _ = a.backend.Stop(cleanupCtx, sessionID)
			}
			_, _ = a.backend.Remove(cleanupCtx, sessionID)
			cancel()
		}
		if !createdWorktree {
			// Existing worktrees are shared; a failed start removes only its
			// own session and never the worktree or branch.
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_, _ = a.backend.RemoveWorktree(cleanupCtx, worktree.ID, RemoveWorktreeOptions{
			DeleteBranch: true, RemoveSessions: true,
		})
	}
	launch, err := a.backend.Create(ctx, session.CreateRequest{
		WorktreeID: worktree.ID, Title: request.Title, Kind: session.KindChat,
		Harness: request.Harness, ProviderID: strings.TrimSpace(request.ProviderID),
		PermissionMode: session.ChatPermissionMode(mode), Model: strings.TrimSpace(request.Model),
	})
	if err != nil {
		cleanupStarted("", false)
		return nil, hostRPCError(err)
	}
	turnID, err := a.backend.PromptChat(ctx, launch.Session.ID, request.Prompt)
	if err != nil {
		cleanupStarted(launch.Session.ID, true)
		return nil, hostRPCError(err)
	}
	if turnID == "" {
		cleanupStarted(launch.Session.ID, true)
		return nil, protocol.Errorf(protocol.ErrInternal, "worker prompt did not start a turn")
	}
	snapshot, err := a.backend.Get(ctx, launch.Session.ID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return protocol.WorkerStartResult{
		Worktree: toWireWorktree(worktree),
		Session:  toWireSession(snapshot),
		TurnID:   turnID,
	}, nil
}

func (a *Agent) handleWorkerSend(ctx context.Context, params []byte) (any, error) {
	var request protocol.WorkerSendParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid worker send request")
	}
	request.SessionID = strings.TrimSpace(request.SessionID)
	request.Prompt = strings.TrimSpace(request.Prompt)
	if request.SessionID == "" || request.Prompt == "" {
		return nil, protocol.InvalidParamsError("session and prompt are required")
	}
	snapshot, err := a.backend.Get(ctx, request.SessionID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if snapshot.BotID != "" || snapshot.WorktreeID == "" || snapshot.Kind != session.KindChat {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "session is not a repository worker")
	}
	if snapshot.State != session.StateLive {
		if snapshot.State == session.StateStarting {
			return nil, protocol.Errorf(protocol.ErrSessionStarting, "session is starting")
		}
		result, resumeErr := a.backend.Resume(ctx, request.SessionID)
		if resumeErr != nil {
			return nil, hostRPCError(resumeErr)
		}
		snapshot = result.Session
	}
	turnID, err := a.backend.PromptChat(ctx, request.SessionID, request.Prompt)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if turnID == "" {
		return nil, protocol.Errorf(protocol.ErrInternal, "worker prompt did not start a turn")
	}
	updated, err := a.backend.Get(ctx, request.SessionID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return protocol.WorkerSendResult{Session: toWireSession(updated), TurnID: turnID}, nil
}

func (a *Agent) handleWorkerStop(ctx context.Context, params []byte) (any, error) {
	var request protocol.WorkerStopParams
	if err := protocol.Decode(params, &request); err != nil || strings.TrimSpace(request.SessionID) == "" {
		return nil, protocol.InvalidParamsError("invalid worker stop request")
	}
	snapshot, err := a.backend.Get(ctx, request.SessionID)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if snapshot.BotID != "" || snapshot.WorktreeID == "" {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "session is not a repository worker")
	}
	if snapshot.State == session.StateLive {
		snapshot, err = a.backend.Stop(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
	}
	return toWireSession(snapshot), nil
}

func (a *Agent) handleBotWake(ctx context.Context, params []byte) (any, error) {
	var request protocol.BotWakeParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid bot wake request")
	}
	request.BotID = strings.TrimSpace(request.BotID)
	request.ChatID = strings.TrimSpace(request.ChatID)
	request.Text = strings.TrimSpace(request.Text)
	if request.BotID == "" || request.ChatID == "" || request.Text == "" {
		return nil, protocol.InvalidParamsError("bot, chat, and text are required")
	}
	if a.bot != nil {
		if _, err := a.bot.Get(ctx, request.BotID); err != nil {
			return nil, hostRPCError(err)
		}
	}
	snapshot, err := a.backend.Get(ctx, request.ChatID)
	if err != nil {
		if errors.Is(err, session.ErrSessionNotFound) {
			return protocol.BotWakeResult{Delivered: false, Reason: "missing"}, nil
		}
		return nil, hostRPCError(err)
	}
	if snapshot.BotID != request.BotID || snapshot.Kind != session.KindChat {
		return nil, protocol.Errorf(protocol.ErrForbidden, "chat does not belong to this bot")
	}
	wire := toWireSession(snapshot)
	if snapshot.State != session.StateLive {
		return protocol.BotWakeResult{Delivered: false, Reason: "not_live", Session: &wire}, nil
	}
	if snapshot.Activity.State == activity.StateWorking {
		return protocol.BotWakeResult{Delivered: false, Reason: "busy", Session: &wire}, nil
	}
	if snapshot.Activity.State == activity.StateWaiting {
		return protocol.BotWakeResult{Delivered: false, Reason: "waiting", Session: &wire}, nil
	}
	origin := strings.TrimSpace(request.Origin)
	if origin == "" {
		origin = "worker"
	}
	var groupSnapshot *groupTurnSnapshot
	if origin == "group" {
		if root, snapErr := a.groupSeatWorkspace(ctx, request.ChatID); snapErr == nil && root != "" {
			value := takeGroupTurnSnapshot(root)
			groupSnapshot = &value
		}
	}
	var turnID string
	if backend, ok := a.backend.(originPromptBackend); ok {
		turnID, err = backend.PromptChatWithOrigin(ctx, request.ChatID, request.Text, origin, request.OriginRef)
	} else {
		turnID, err = a.backend.PromptChat(ctx, request.ChatID, request.Text)
	}
	if err != nil {
		switch {
		case errors.Is(err, session.ErrChatTurnActive):
			return protocol.BotWakeResult{Delivered: false, Reason: "busy", Session: &wire}, nil
		case errors.Is(err, session.ErrSessionNotLive):
			return protocol.BotWakeResult{Delivered: false, Reason: "not_live", Session: &wire}, nil
		default:
			return nil, hostRPCError(err)
		}
	}
	if groupSnapshot != nil && turnID != "" {
		a.groupSnapshots.put(groupSnapshotKey(request.ChatID, turnID), *groupSnapshot)
	}
	return protocol.BotWakeResult{Delivered: true, TurnID: turnID, Session: &wire}, nil
}

func (a *Agent) handleSessionChatActivity(ctx context.Context, params []byte) (any, error) {
	var request protocol.SessionChatActivityParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid chat activity request")
	}
	backend, ok := a.backend.(chatActivityBackend)
	if !ok {
		return nil, protocol.Errorf(protocol.ErrHostUnsupported, "chat activity is unavailable on this host")
	}
	if err := backend.AppendChatActivity(ctx, request.SessionID, request.OriginRef, request.Payload); err != nil {
		return nil, hostRPCError(err)
	}
	return map[string]any{"ok": true}, nil
}
