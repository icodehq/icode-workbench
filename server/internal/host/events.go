package host

import (
	"context"
	"sync"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func (a *Agent) startSubscription(streamID string) error {
	a.mu.Lock()
	if _, exists := a.subscriptions[streamID]; exists {
		a.mu.Unlock()
		return protocol.Errorf(protocol.ErrInvalidRequest, "subscription already exists")
	}
	a.mu.Unlock()
	sessionSub, err := a.backend.SubscribeSessions(256)
	if err != nil {
		return protocol.Errorf(protocol.ErrInternal, "host events are unavailable")
	}
	if sessionSub == nil {
		return protocol.Errorf(protocol.ErrInternal, "host events are unavailable")
	}
	workspaceSub, err := a.backend.SubscribeWorkspace(256)
	if err != nil {
		sessionSub.Close()
		return protocol.Errorf(protocol.ErrInternal, "host events are unavailable")
	}
	conn := a.currentConn()
	if conn == nil {
		sessionSub.Close()
		if workspaceSub != nil {
			workspaceSub.Close()
		}
		return protocol.Errorf(protocol.ErrAPIOffline, "control connection is unavailable")
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.addSubscription(streamID, cancel)
	go a.runHostEvents(ctx, conn, streamID, sessionSub, workspaceSub)
	return nil
}

func (a *Agent) runHostEvents(ctx context.Context, conn *protocol.Conn, streamID string,
	sessionSub *session.Subscription, workspaceSub *workspace.Subscription) {
	defer a.removeSubscription(streamID)
	defer sessionSub.Close()
	if workspaceSub != nil {
		defer workspaceSub.Close()
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		a.runSessionEvents(ctx, conn, streamID, sessionSub)
	}()
	if workspaceSub != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			a.runWorkspaceEvents(ctx, conn, streamID, workspaceSub)
		}()
	}
	wg.Wait()
}

func (a *Agent) runSessionEvents(ctx context.Context, conn *protocol.Conn, streamID string, subscription *session.Subscription) {
	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-subscription.Events:
			if !ok {
				return
			}
			if err := a.forwardSessionEvent(ctx, conn, streamID, event); err != nil {
				return
			}
		}
	}
}

func (a *Agent) forwardSessionEvent(ctx context.Context, conn *protocol.Conn, streamID string, event session.Event) error {
	switch event.Kind {
	case session.EventRemoved:
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventSessionRemoved, RemovedID: event.SessionID})
	case session.EventLagged:
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventLagged, Dropped: event.Dropped})
	case session.EventStateChanged, session.EventActivityChanged:
		snapshot, err := a.backend.Get(ctx, event.SessionID)
		if err != nil {
			return nil
		}
		wire := toWireSession(snapshot)
		kind := protocol.HostEventSessionChanged
		if event.Kind == session.EventActivityChanged {
			kind = protocol.HostEventSessionActivity
		}
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: kind, Session: &wire})
	case session.EventChat:
		if event.Chat == nil {
			return nil
		}
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{
				Kind: protocol.HostEventChat,
				Chat: []protocol.ChatEvent{{
					SessionID: event.SessionID,
					TurnID:    event.Chat.TurnID,
					Ordinal:   event.Ordinal,
					Type:      event.Chat.Type,
					Data:      event.Chat.Data,
				}},
			})
	default:
		return nil
	}
}

func (a *Agent) runWorkspaceEvents(ctx context.Context, conn *protocol.Conn, streamID string, subscription *workspace.Subscription) {
	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-subscription.Events:
			if !ok {
				return
			}
			if err := a.forwardWorkspaceEvent(ctx, conn, streamID, event); err != nil {
				return
			}
		}
	}
}

func (a *Agent) forwardWorkspaceEvent(ctx context.Context, conn *protocol.Conn, streamID string, event workspace.Event) error {
	switch event.Kind {
	case workspace.EventLagged:
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventLagged, Dropped: event.Dropped})
	case workspace.EventRepoChanged:
		repo, err := a.backend.Repository(ctx, event.RepoID)
		if err != nil {
			return nil
		}
		wire := toWireRepo(repo)
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventRepoChanged, Repo: &wire})
	case workspace.EventRepoRemoved:
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventRepoRemoved, RemovedID: event.RemovedID})
	case workspace.EventWorktreeChanged:
		worktree, err := a.backend.Worktree(ctx, event.WorktreeID)
		if err != nil {
			return nil
		}
		wire := toWireWorktree(worktree)
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventWorktreeChanged, Worktree: &wire})
	case workspace.EventWorktreeRemoved:
		return conn.SendStream(ctx, streamID, protocol.StreamHostEvent,
			protocol.HostEvent{Kind: protocol.HostEventWorktreeRemoved, RemovedID: event.RemovedID})
	default:
		return nil
	}
}
