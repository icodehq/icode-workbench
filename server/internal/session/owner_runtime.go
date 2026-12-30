package session

import (
	"context"
	"os"
	"path/filepath"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func (s *Service) removeTerminalProcess(ctx context.Context, sessionID, incarnationID string, rt *sessionRuntime) {
	if s.opts.TerminalOwner != nil {
		_ = s.opts.TerminalOwner.RemoveTerminal(ctx, sessionID, incarnationID)
		return
	}
	if s.pty != nil && incarnationID != "" {
		_ = s.pty.Remove(incarnationID)
	}
	_ = rt
}

func (s *Service) providerCleanupForIncarnation(incarnationID string) func() error {
	root := s.opts.ProviderRoot
	if root == "" {
		root = filepath.Join(s.opts.DataDir, "providers")
	}
	dir := filepath.Join(root, "ephemeral", incarnationID)
	return func() error {
		if incarnationID == "" {
			return nil
		}
		return os.RemoveAll(dir)
	}
}

func (s *Service) recordOwnerRuntime(ctx context.Context, sessionID, incarnationID string, rt *sessionRuntime) {
	if rt == nil {
		return
	}
	var info OwnerInfo
	if rt.chat != nil {
		info, _ = rt.chat.(OwnerInfo)
	}
	if info == nil && rt.pty != nil {
		info, _ = rt.pty.(OwnerInfo)
	}
	if info == nil {
		return
	}
	slotID, version, protocol, runtimeID := info.OwnerSlotInfo()
	store, err := s.mustStore()
	if err != nil {
		return
	}
	_ = store.SessionOwner().Upsert(ctx, hostdata.SessionOwnerRuntime{
		SessionID: sessionID, IncarnationID: incarnationID,
		SlotID: slotID, DaemonVersion: version, DaemonProtocol: protocol,
		RuntimeID: runtimeID,
	})
}

func (s *Service) consumeOwnerActivity(ch <-chan OwnerActivityUpdate) {
	for {
		select {
		case <-s.transitionStop:
			return
		case update, ok := <-ch:
			if !ok {
				return
			}
			if s.activity == nil {
				continue
			}
			s.activity.ApplyProjection(update.SessionID, update.IncarnationID, update.Harness, update.Summary, update.ClaudeSessionID)
		}
	}
}

func (s *Service) adoptSessions(ctx context.Context) error {
	if len(s.opts.Adoptions) == 0 {
		return nil
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	for _, ad := range s.opts.Adoptions {
		rec, err := store.Sessions().Get(ctx, ad.SessionID)
		if err != nil {
			continue
		}
		if rec.IncarnationID != ad.IncarnationID {
			continue
		}
		if rec.State == StateStarting {
			if ok, err := store.Sessions().MarkLive(ctx, rec.ID, rec.IncarnationID, s.now()); err == nil && ok {
				rec.State = StateLive
			}
		}
		if rec.State != StateLive {
			continue
		}
		rt := &sessionRuntime{incarnationID: ad.IncarnationID, harness: rec.Harness}
		rt.providerClean = s.providerCleanupForIncarnation(ad.IncarnationID)
		switch {
		case rec.Kind == KindChat && ad.Chat != nil:
			rt.chat = ad.Chat
			rt.chatWork = newChatWorkState()
			if s.activity != nil && ad.Activity != nil {
				s.activity.ApplyProjection(rec.ID, rec.IncarnationID, rec.Harness, *ad.Activity, "")
			}
			s.setRuntime(rec.ID, rt)
			s.reconcileAdoptedRequests(ctx, rec.ID, rec.IncarnationID, ad.PendingRequests)
			go s.watchChat(rec.ID, rec.IncarnationID, ad.Chat)
		case rec.Kind != KindChat && ad.Terminal != nil:
			rt.pty = ad.Terminal
			if s.activity != nil && ad.Activity != nil {
				s.activity.ApplyProjection(rec.ID, rec.IncarnationID, rec.Harness, *ad.Activity, "")
			}
			s.setRuntime(rec.ID, rt)
			go s.watchExit(rec.ID, rec.IncarnationID, ad.Terminal)
		default:
			continue
		}
		s.recordOwnerRuntime(ctx, rec.ID, rec.IncarnationID, rt)
		s.publishState(rec)
	}
	return nil
}

func (s *Service) reconcileAdoptedRequests(ctx context.Context, sessionID, incarnationID string, liveRequests []string) {
	store, err := s.mustStore()
	if err != nil {
		return
	}
	keep := map[string]bool{}
	for _, id := range liveRequests {
		keep[id] = true
	}
	pending, err := store.Chat().PendingRequests(ctx, sessionID, incarnationID)
	if err != nil {
		return
	}
	now := s.now()
	for _, request := range pending {
		if keep[request.RequestID] {
			continue
		}
		_, _ = store.Chat().ResolveRequest(ctx, sessionID, incarnationID, request.RequestID,
			"expired", `{"reason":"owner_gone"}`, now)
	}
	// Ensure daemon pending requests have durable rows so the UI can answer
	// them even if their replay event was already acknowledged.
	for _, requestID := range liveRequests {
		if _, err := store.Chat().GetChatRequest(ctx, sessionID, incarnationID, requestID); err != nil {
			// The replay event handler will RecordRequest; nothing to invent
			// here without kind/payload.
			_ = requestID
		}
	}
}

// StopAllOwnerSessions stops every live session with requested semantics. It
// is used by Stop & Quit and storage-move before shutting the host down.
func (s *Service) StopAllOwnerSessions(ctx context.Context) error {
	sessions, err := s.List(ctx, "")
	if err != nil {
		return err
	}
	var firstErr error
	for _, snapshot := range sessions {
		if snapshot.State != StateLive && snapshot.State != StateStarting {
			continue
		}
		if _, err := s.Stop(ctx, snapshot.ID); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// HasOwnerSessions reports whether the service delegates session ownership to
// a daemon slot.
func (s *Service) HasOwnerSessions() bool { return s.opts.TerminalOwner != nil }

var _ = activity.Summary{}
