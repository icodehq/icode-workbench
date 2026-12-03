package host

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func (a *Agent) startSubscription(streamID string) error {
	a.mu.Lock()
	if _, exists := a.subscriptions[streamID]; exists {
		a.mu.Unlock()
		return protocol.Errorf(protocol.ErrInvalidRequest, "subscription already exists")
	}
	a.mu.Unlock()
	subscription, err := a.backend.Subscribe(256)
	if err != nil {
		return protocol.Errorf(protocol.ErrInternal, "session subscription is unavailable")
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.addSubscription(streamID, cancel)
	go a.runSessionEvents(ctx, streamID, subscription)
	return nil
}

func (a *Agent) runSessionEvents(ctx context.Context, streamID string, subscription *session.Subscription) {
	defer subscription.Close()
	defer a.removeSubscription(streamID)
	conn := a.currentConn()
	if conn == nil {
		return
	}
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
		return conn.SendStream(ctx, streamID, protocol.StreamSessionRemoved,
			protocol.SessionRemovedEvent{SessionID: event.SessionID})
	case session.EventLagged:
		if err := conn.SendStream(ctx, streamID, protocol.StreamSessionLagged,
			protocol.SessionLaggedEvent{Dropped: event.Dropped}); err != nil {
			return err
		}
		sessions, err := a.backend.List(ctx)
		if err != nil {
			return nil
		}
		for _, snapshot := range sessions {
			if err := conn.SendStream(ctx, streamID, protocol.StreamSessionState, toWireSnapshot(snapshot)); err != nil {
				return err
			}
		}
		return nil
	case session.EventStateChanged:
		snapshot, err := a.backend.Get(ctx, event.SessionID)
		if err != nil {
			return nil
		}
		return conn.SendStream(ctx, streamID, protocol.StreamSessionState, toWireSnapshot(snapshot))
	case session.EventActivityChanged:
		snapshot, err := a.backend.Get(ctx, event.SessionID)
		if err != nil {
			return nil
		}
		return conn.SendStream(ctx, streamID, protocol.StreamSessionActivity, toWireSnapshot(snapshot))
	default:
		return nil
	}
}
