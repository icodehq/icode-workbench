package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

// maxChatPayloadBytes bounds durable prompt and item payloads. Tool output can
// be arbitrarily large; the live stream still carries the full event.
const maxChatPayloadBytes = 1 << 20

// chatCleanupTimeout bounds the daemon/bridge close performed on terminal chat
// paths so a stuck bridge cannot block session finalization indefinitely.
var chatCleanupTimeout = 8 * time.Second

func (s *Service) chatAdapter(harnessID string) (ChatAdapterInfo, bool) {
	if s.chat == nil {
		return ChatAdapterInfo{}, false
	}
	for _, info := range s.chat.Adapters() {
		if info.Harness == harnessID {
			return info, true
		}
	}
	return ChatAdapterInfo{}, false
}

func (s *Service) relaunchChat(ctx context.Context, rec hostdata.Session, resume bool) (LaunchResult, error) {
	if s.chat == nil {
		return LaunchResult{}, ErrChatUnavailable
	}
	if err := s.chat.Start(ctx); err != nil {
		return LaunchResult{}, fmt.Errorf("%w: %v", ErrChatUnavailable, err)
	}
	target, err := s.resolveTarget(ctx, rec)
	if err != nil {
		return LaunchResult{}, err
	}
	def, detection, err := s.detect(ctx, rec.Harness)
	if err != nil {
		return LaunchResult{}, err
	}
	var providerCfg provider.Config
	var providerPlan *provider.Plan
	if rec.ProviderID != "" {
		providerCfg, providerPlan, err = s.resolveProvider(ctx, rec.Harness, rec.ProviderID)
		if err != nil {
			return LaunchResult{}, err
		}
	}
	if err := s.prepareTrust(ctx, rec.Harness, target.Path, rec.ApprovalMode); err != nil {
		return LaunchResult{}, err
	}
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	chatSession, err := store.Chat().GetChatSession(ctx, rec.ID)
	if err != nil {
		return LaunchResult{}, err
	}
	permissionMode := normalizeChatPermission(chatSession.PermissionMode)
	info, ok := s.chatAdapter(rec.Harness)
	if !ok || !chatPermissionSupported(info, permissionMode) {
		return LaunchResult{}, fmt.Errorf("%w: %s", ErrUnsupportedPermissionMode, permissionMode)
	}
	providerHandle := ""
	if resume {
		if chatSession.ProviderHandle == "" {
			return LaunchResult{}, ErrNotResumable
		}
		providerHandle = chatSession.ProviderHandle
	} else {
		if err := store.Chat().DeleteJournal(ctx, rec.ID); err != nil {
			return LaunchResult{}, err
		}
		if err := store.Chat().SetProviderHandle(ctx, rec.ID, ""); err != nil {
			return LaunchResult{}, err
		}
	}
	incarnationID := s.opts.NewID("inc_")
	if err := validateGeneratedID("inc_", incarnationID); err != nil {
		return LaunchResult{}, err
	}
	oldIncarnation := rec.IncarnationID
	ok, err = store.Sessions().MarkStarting(ctx, rec.ID, incarnationID, "", s.now())
	if err != nil {
		return LaunchResult{}, err
	}
	if !ok {
		return LaunchResult{}, ErrLiveSession
	}
	rec.State = StateStarting
	rec.IncarnationID = incarnationID
	rec.ExitCode = nil
	rec.ExitRequested = false
	rec.Error = nil
	if rt := s.runtimeFor(rec.ID); rt != nil {
		if rt.chat != nil {
			s.closeRuntimeChat(ctx, rt, rt.chat)
		}
		s.closePrepared(rt)
		if rt.pty != nil && oldIncarnation != "" {
			s.removeTerminalProcess(ctx, rec.ID, oldIncarnation, rt)
		}
		s.clearRuntimeFor(rec.ID, rt.incarnationID)
	}
	model := strings.TrimSpace(chatSession.Model)
	if model == "" && rec.ProviderID != "" {
		model = providerCfg.Model
	}
	return s.launchChat(ctx, rec, target.Path, def, detection, providerCfg, providerPlan,
		model, permissionMode, providerHandle, target.Instructions, target.ManageBots, 0, 0)
}

func (s *Service) launchChat(
	ctx context.Context,
	rec hostdata.Session,
	worktreePath string,
	def harness.Definition,
	detection harness.Detection,
	providerCfg provider.Config,
	providerPlan *provider.Plan,
	model string,
	permissionMode ChatPermissionMode,
	resumeHandle string,
	instructions string,
	manageBots bool,
	cols, rows uint16,
) (LaunchResult, error) {
	_ = cols
	_ = rows
	if s.chat == nil {
		return LaunchResult{}, ErrChatUnavailable
	}
	providerSpec := provider.LaunchSpec{}
	closeProvider := func() error { return nil }
	if providerPlan != nil {
		if s.providerFiles == nil {
			return s.failLaunch(ctx, rec, stageProvider, fmt.Errorf("%w: no provider files", ErrProviderUnavailable))
		}
		materialization, err := s.providerFiles.Materialize(ctx, providerCfg, providerPlan, rec.IncarnationID)
		if err != nil {
			return s.failLaunch(ctx, rec, stageProvider, err)
		}
		providerSpec = materialization.Spec
		if materialization.Close != nil {
			closeProvider = materialization.Close
		}
	}

	env := make(map[string]string, len(providerSpec.Env)+4)
	for key, value := range providerSpec.Env {
		env[key] = value
	}
	if rec.BotID != "" && s.opts.BotEnv != nil {
		botEnv, botErr := s.opts.BotEnv(ctx, rec.BotID, rec.ID)
		if botErr != nil {
			if s.opts.Warnf != nil {
				s.opts.Warnf("bot cli environment: %v", botErr)
			}
		} else if len(botEnv) > 0 {
			for key, value := range botEnv {
				env[key] = value
			}
			guide := s.opts.BotWorkGuide
			if manageBots {
				guide = combineInstructions(guide, BotManagementGuide)
			}
			instructions = combineInstructions(instructions, guide)
		}
	}
	if def.SessionDirEnv != "" {
		dir := s.agentSessionDir(rec)
		if !filepath.IsAbs(dir) {
			closeProvider()
			return s.failLaunch(ctx, rec, stageProvider, fmt.Errorf("%w: agent session dir must be absolute", ErrInvalidRequest))
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			closeProvider()
			return s.failLaunch(ctx, rec, stageProvider, err)
		}
		env[def.SessionDirEnv] = dir
	}

	program := ""
	args := append([]string(nil), detection.Argv...)
	if len(args) > 0 {
		program = args[0]
		args = args[1:]
	}
	args = append(args, providerSpec.Args...)

	s.activity.BindIncarnation(rec.ID, rec.IncarnationID)
	request := ChatOpenRequest{
		SessionID:      rec.ID,
		IncarnationID:  rec.IncarnationID,
		WorktreePath:   worktreePath,
		Title:          rec.Title,
		Harness:        rec.Harness,
		Launch:         ChatLaunchSpec{Program: program, Args: args, Env: env, Cwd: worktreePath},
		Model:          model,
		PermissionMode: permissionMode,
		ProviderHandle: resumeHandle,
		Instructions:   instructions,
	}
	var (
		chat ChatSession
		err  error
	)
	if resumeHandle == "" {
		chat, err = s.chat.Open(ctx, request)
	} else {
		chat, err = s.chat.Resume(ctx, request)
	}
	if err != nil {
		closeProvider()
		return s.failLaunch(ctx, rec, stageSpawn, err)
	}

	rt := &sessionRuntime{
		chat:          chat,
		incarnationID: rec.IncarnationID,
		harness:       rec.Harness,
		providerClean: closeProvider,
		chatWork:      newChatWorkState(),
	}
	s.setRuntime(rec.ID, rt)

	fail := func(transitionErr error) (LaunchResult, error) {
		s.closeRuntimeChat(ctx, rt, chat)
		s.clearRuntimeFor(rec.ID, rec.IncarnationID)
		s.closePrepared(rt)
		return s.failLaunch(ctx, rec, stageSpawn, s.launchFailureCause(ctx, rec, transitionErr))
	}

	// Transition to live before the watcher starts: the proxy buffers events
	// and SubscribeRaw replays from sequence 0, so nothing is lost while the
	// row is still starting and the watcher cannot race the initial state.
	ok, err := s.storeMarkLive(ctx, rec.ID, rec.IncarnationID)
	if err != nil || !ok {
		return fail(err)
	}
	if handle := chat.ProviderHandle(); handle != "" {
		_ = s.store.Chat().SetProviderHandle(ctx, rec.ID, handle)
	}

	launch := &chatWatchLaunch{ready: make(chan struct{}), done: make(chan struct{})}
	go s.watchChat(rec.ID, rec.IncarnationID, chat, launch)
	<-launch.ready

	launch.mu.Lock()
	if launch.ended {
		// The stream was already dead at launch: the watcher is finalizing
		// the row with the real failure reason. Wait for it so the launch
		// error, the row and the cleanup agree.
		launch.mu.Unlock()
		<-launch.done
		return fail(nil)
	}
	updated, getErr := s.get(ctx, rec.ID)
	if getErr != nil {
		launch.mu.Unlock()
		return fail(getErr)
	}
	if updated.IncarnationID != rec.IncarnationID || updated.State != hostdata.SessionStateLive {
		launch.mu.Unlock()
		return fail(nil)
	}
	s.recordOwnerRuntime(ctx, rec.ID, rec.IncarnationID, rt)
	s.publishState(updated)
	launch.mu.Unlock()

	// Prompts left waiting by a stopped turn or an older host stay paused after
	// a restart; the user resumes the queue explicitly. Only spawn the hold when
	// a queue survived the launch: a prompt queued after the session came back
	// must not be caught by a late-running hold.
	if queued, err := s.store.Chat().HasQueuedPrompts(ctx, updated.ID); err == nil && queued {
		go s.holdQueueAfterRestart(updated.ID, updated.IncarnationID)
	}
	return LaunchResult{Session: s.snapshot(updated)}, nil
}

// chatWatchLaunch coordinates a launch-managed chat watcher with the initial
// transition. ready closes after startup events already buffered on the
// stream are handled and the watcher knows whether the stream was already
// dead; done closes when the watcher returns; mu serializes the launch's live
// transition with event handling and the fallback termination.
type chatWatchLaunch struct {
	mu    sync.Mutex
	ready chan struct{}
	done  chan struct{}
	ended bool
}

func (s *Service) watchChat(sessionID, incarnationID string, chat ChatSession, launches ...*chatWatchLaunch) {
	var launch *chatWatchLaunch
	if len(launches) > 0 {
		launch = launches[0]
	}
	acker, _ := chat.(OwnerEventAcker)
	events := chat.Events()
	var buffered []ChatEvent
	if launch != nil {
		launch.ended = chatStreamEnded(chat, events, &buffered)
	}
	handle := func(event ChatEvent) {
		if launch != nil {
			launch.mu.Lock()
			defer launch.mu.Unlock()
		}
		s.handleChatEvent(sessionID, incarnationID, chat, event)
		if acker != nil && event.OwnerSeq > 0 {
			acker.AckEvent(event.OwnerSeq)
		}
	}
	for _, event := range buffered {
		handle(event)
	}
	if launch != nil {
		close(launch.ready)
		defer close(launch.done)
	}
	for event := range events {
		handle(event)
	}
	s.finishChatWatch(sessionID, incarnationID, chat, launch)
}

// chatStreamEnded drains events already buffered on the stream without
// blocking and reports whether the stream has ended: its channel is closed or
// the session reports its live stream is already closed.
func chatStreamEnded(chat ChatSession, events <-chan ChatEvent, buffered *[]ChatEvent) bool {
	if reporter, ok := chat.(interface{ StreamClosed() bool }); ok && reporter.StreamClosed() {
		return true
	}
	for {
		select {
		case event, ok := <-events:
			if !ok {
				return true
			}
			*buffered = append(*buffered, event)
		default:
			return false
		}
	}
}

func (s *Service) finishChatWatch(sessionID, incarnationID string, chat ChatSession, launch *chatWatchLaunch) {
	if launch != nil {
		// Wait for the launch's live transition decision before failing the
		// row so the two cannot interleave.
		launch.mu.Lock()
		defer launch.mu.Unlock()
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != incarnationID || s.stopWasRequested(rt) {
		return
	}
	s.mu.Lock()
	shutdown := s.shutdown
	s.mu.Unlock()
	if shutdown {
		return
	}
	store, err := s.mustStore()
	if err != nil {
		return
	}
	rec, err := store.Sessions().Get(context.Background(), sessionID)
	if err != nil || rec.IncarnationID != incarnationID || rec.State.Terminal() {
		// Already finalized (for example by a session.exited event) or
		// superseded by a newer incarnation; never overwrite its error.
		return
	}
	reason := "the bridge session ended unexpectedly"
	s.applyChatActivity(sessionID, incarnationID, rt.harness,
		activity.TerminalError, nil, nil, &reason, false, outcomePtr(activity.OutcomeFailed))
	s.finishChatSession(sessionID, incarnationID, hostdata.SessionStateFailed,
		&SessionError{Code: "bridge_exited", Message: reason}, false)
}

// clearRuntimeFor removes the registered runtime for sessionID when it still
// belongs to incarnationID.
func (s *Service) clearRuntimeFor(sessionID, incarnationID string) {
	s.mu.Lock()
	if rt := s.runtimes[sessionID]; rt != nil && (incarnationID == "" || rt.incarnationID == incarnationID) {
		delete(s.runtimes, sessionID)
	}
	s.mu.Unlock()
}

// closeRuntimeChat closes the daemon/bridge chat behind rt at most once. The
// close is best-effort and bounded so a stuck bridge cannot block session
// finalization indefinitely; the runtime-local latch makes terminal events,
// watcher fallbacks, stop, and remove cleanup idempotent.
func (s *Service) closeRuntimeChat(ctx context.Context, rt *sessionRuntime, chat ChatSession) {
	if rt == nil || chat == nil {
		return
	}
	rt.mu.Lock()
	if rt.chatClosed {
		rt.mu.Unlock()
		return
	}
	rt.chatClosed = true
	rt.mu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), chatCleanupTimeout)
	defer cancel()
	_ = chat.Close(closeCtx)
}

func (s *Service) stopRequestedFor(sessionID, incarnationID string) bool {
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != incarnationID {
		return false
	}
	return s.stopWasRequested(rt)
}

// deleteOwnerBindingForIncarnation deletes the owner binding only when it still
// belongs to incarnationID, so a late cleanup from an old incarnation cannot
// remove the binding of a newer one.
func deleteOwnerBindingForIncarnation(ctx context.Context, store *hostdata.Store, sessionID, incarnationID string) {
	owner, err := store.SessionOwner().Get(ctx, sessionID)
	if err != nil || owner.IncarnationID != incarnationID {
		return
	}
	_ = store.SessionOwner().Delete(ctx, sessionID)
}

func (s *Service) handleChatEvent(sessionID, incarnationID string, chat ChatSession, event ChatEvent) {
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != incarnationID {
		return
	}
	store, err := s.mustStore()
	if err != nil {
		return
	}
	data := eventData(event.Data)
	scopedAgentID := chatScopedAgentID(event.Type, data)
	if event.Type == "reasoning.completed" && scopedAgentID == "" {
		event = s.withReasoningDuration(sessionID, event, data)
	}
	if event.Type == "background_task.updated" {
		id, _ := data["id"].(string)
		kind, _ := data["kind"].(string)
		state, _ := data["state"].(string)
		ambient, _ := data["ambient"].(bool)
		if rt.chatWork != nil {
			rt.chatWork.updateTask(id, kind, state, ambient)
			s.refreshChatWorkActivity(sessionID, incarnationID, rt)
		}
	}
	if event.Type == "subagent.updated" {
		id, _ := data["id"].(string)
		state, _ := data["state"].(string)
		if rt.chatWork != nil {
			rt.chatWork.updateSubagent(id, state)
			s.refreshChatWorkActivity(sessionID, incarnationID, rt)
		}
	}
	switch event.Type {
	case "turn.started":
		if event.TurnID == "" {
			return
		}
		created, _ := store.Chat().EnsureTurn(context.Background(), hostdata.ChatTurn{
			TurnID: event.TurnID, SessionID: sessionID, IncarnationID: incarnationID,
			State: "streaming", Prompt: "", AttachmentsJSON: "[]", StartedAt: s.now(),
		})
		_ = store.Chat().SetTurnState(context.Background(), sessionID, incarnationID, event.TurnID, "streaming")
		if rt.chatWork != nil {
			rt.chatWork.setTurnActive(true)
		}
		s.applyChatActivity(sessionID, incarnationID, rt.harness, activity.TerminalWorking, nil, nil, nil, false, nil)
		_, auto := data["auto"].(bool)
		if created || auto {
			s.publishChatEvent(sessionID, incarnationID, event, 0)
		}
		return
	case "session.status":
		if handle, ok := data["providerHandle"].(string); ok && handle != "" {
			_ = store.Chat().SetProviderHandle(context.Background(), sessionID, handle)
		}
		return
	case "reasoning.delta":
		if scopedAgentID == "" {
			s.noteReasoningDelta(sessionID, event.TurnID)
		}
		s.publishChatEvent(sessionID, incarnationID, event, 0)
		return
	case "message.delta", "tool.updated", "command.output", "context.compacting":
		s.publishChatEvent(sessionID, incarnationID, event, 0)
		return
	case "turn.completed", "turn.failed", "turn.cancelled":
		s.finishChatTurn(sessionID, incarnationID, event, data)
		return
	case "permission.requested":
		s.handleChatPermissionRequested(sessionID, incarnationID, chat, event, data)
		return
	case "permission.resolved":
		requestID, _ := data["requestId"].(string)
		if requestID != "" {
			_, _ = store.Chat().ResolveRequest(context.Background(), sessionID, incarnationID, requestID,
				"answered", string(event.Data), s.now())
		}
		s.applyChatActivity(sessionID, incarnationID, rt.harness, activity.TerminalWorking, nil, nil, nil, false, nil)
		s.setChatTurnState(sessionID, incarnationID, event.TurnID, "streaming")
		s.publishChatEvent(sessionID, incarnationID, event, 0)
		return
	case "question.requested":
		s.handleChatQuestionRequested(sessionID, incarnationID, event, data)
		return
	case "question.resolved":
		requestID, _ := data["requestId"].(string)
		if requestID != "" {
			_, _ = store.Chat().ResolveRequest(context.Background(), sessionID, incarnationID, requestID,
				"answered", string(event.Data), s.now())
		}
		s.applyChatActivity(sessionID, incarnationID, rt.harness, activity.TerminalWorking, nil, nil, nil, false, nil)
		s.setChatTurnState(sessionID, incarnationID, event.TurnID, "streaming")
		s.publishChatEvent(sessionID, incarnationID, event, 0)
		return
	case "session.exited":
		s.finalizeChatExit(sessionID, incarnationID, data)
		return
	case "usage.updated":
		usage, _ := json.Marshal(data["usage"])
		if event.TurnID != "" {
			_ = store.Chat().SetTurnUsage(context.Background(), sessionID, incarnationID, event.TurnID, string(usage))
		}
		s.publishChatEvent(sessionID, incarnationID, event, 0)
		return
	}

	key := chatItemKey(event, data)
	if key == "" {
		return
	}
	if scopedAgentID != "" {
		key = "agent:" + scopedAgentID + ":" + key
	}
	ordinal, err := store.Chat().AppendItem(context.Background(), hostdata.ChatItem{
		SessionID: sessionID, IncarnationID: incarnationID, TurnID: event.TurnID,
		BridgeSeq: int64(event.Seq), ItemKey: key, Kind: event.Type,
		Payload: cappedChatPayload(event.Data), AgentID: scopedAgentID,
		CreatedAt: s.now(), UpdatedAt: s.now(),
	})
	if err != nil {
		s.addWarning("chat journal write failed: " + err.Error())
		return
	}
	if event.Type == "tool.started" && scopedAgentID == "" {
		if name, ok := data["name"].(string); ok {
			s.applyChatActivity(sessionID, incarnationID, rt.harness, activity.TerminalWorking, nil, &name, nil, false, nil)
		}
	}
	s.publishChatEvent(sessionID, incarnationID, event, ordinal)
}

func (s *Service) finishChatTurn(sessionID, incarnationID string, event ChatEvent, data map[string]any) {
	store, err := s.mustStore()
	if err != nil {
		return
	}
	turnID := event.TurnID
	if turnID == "" {
		return
	}
	s.clearReasoningStart(sessionID, turnID)
	state := "completed"
	stopReason, _ := data["stopReason"].(string)
	errorCode, errorMessage := "", ""
	var outcome *activity.Outcome
	activityState := activity.TerminalDone
	if event.Type == "turn.failed" {
		state = "failed"
		errorCode = "turn_failed"
		errorMessage, _ = data["reason"].(string)
		failed := activity.OutcomeFailed
		outcome = &failed
		activityState = activity.TerminalError
	} else if event.Type == "turn.cancelled" {
		state = "cancelled"
		activityState = activity.TerminalIdle
	} else {
		completed := activity.OutcomeCompleted
		outcome = &completed
	}
	_ = store.Chat().FinishTurn(context.Background(), sessionID, incarnationID, turnID,
		state, stopReason, errorCode, errorMessage, "", s.now())
	if rt := s.runtimeFor(sessionID); rt != nil && rt.chatWork != nil {
		rt.chatWork.finishTurn(activityState, outcome, state == "completed")
	}
	s.applyChatActivity(sessionID, incarnationID, s.runtimeHarness(sessionID), activityState,
		nil, nil, nil, state == "completed", outcome)
	s.publishChatEvent(sessionID, incarnationID, event, 0)
	switch state {
	case "completed":
		// A normal finish continues the queue.
		go s.dispatchQueuedChat(sessionID, incarnationID)
	case "cancelled":
		// A personal Stop pauses the queue instead of flushing it.
		s.holdQueueAfterTurn(sessionID, incarnationID, "stopped")
	default:
		s.holdQueueAfterTurn(sessionID, incarnationID, "failed")
	}
}

func (s *Service) handleChatPermissionRequested(sessionID, incarnationID string, chat ChatSession, event ChatEvent, data map[string]any) {
	requestID, _ := data["requestId"].(string)
	if requestID == "" {
		return
	}
	store, err := s.mustStore()
	if err != nil {
		return
	}
	// Replayed events for already-resolved requests must not reopen a stale
	// pending row during host adoption.
	if existing, err := store.Chat().GetChatRequest(context.Background(), sessionID, incarnationID, requestID); err == nil && existing.State != "pending" {
		return
	}
	// Mark the turn waiting before publishing the pending request so history
	// readers never observe a pending request on a still-streaming turn.
	s.setChatTurnState(sessionID, incarnationID, event.TurnID, "waiting_input")
	payload := string(event.Data)
	_ = store.Chat().RecordRequest(context.Background(), hostdata.ChatRequest{
		RequestID: requestID, SessionID: sessionID, IncarnationID: incarnationID,
		TurnID: event.TurnID, Kind: "permission", Payload: payload, State: "pending",
		CreatedAt: s.now(),
	})
	mode := s.chatPermissionMode(sessionID)
	if mode == ChatPermissionFullAccess {
		_ = chat.Respond(context.Background(), ChatResponse{
			RequestID: requestID, Kind: "permission", Decision: "allow",
		})
		return
	}
	s.applyChatActivity(sessionID, incarnationID, s.runtimeHarness(sessionID), activity.TerminalWaiting,
		attentionKind(activity.ProgramPermission), nil, nil, false, nil)
	s.publishChatEvent(sessionID, incarnationID, event, 0)
}

func (s *Service) handleChatQuestionRequested(sessionID, incarnationID string, event ChatEvent, data map[string]any) {
	requestID, _ := data["requestId"].(string)
	if requestID == "" {
		return
	}
	store, err := s.mustStore()
	if err != nil {
		return
	}
	if existing, err := store.Chat().GetChatRequest(context.Background(), sessionID, incarnationID, requestID); err == nil && existing.State != "pending" {
		return
	}
	// Mark the turn waiting before publishing the pending request so history
	// readers never observe a pending request on a still-streaming turn.
	s.setChatTurnState(sessionID, incarnationID, event.TurnID, "waiting_input")
	_ = store.Chat().RecordRequest(context.Background(), hostdata.ChatRequest{
		RequestID: requestID, SessionID: sessionID, IncarnationID: incarnationID,
		TurnID: event.TurnID, Kind: "question", Payload: string(event.Data), State: "pending",
		CreatedAt: s.now(),
	})
	s.applyChatActivity(sessionID, incarnationID, s.runtimeHarness(sessionID), activity.TerminalWaiting,
		attentionKind(activity.ProgramQuestion), nil, nil, false, nil)
	s.publishChatEvent(sessionID, incarnationID, event, 0)
}

func (s *Service) finalizeChatExit(sessionID, incarnationID string, data map[string]any) {
	if s.stopRequestedFor(sessionID, incarnationID) {
		s.finishChatSession(sessionID, incarnationID, hostdata.SessionStateExited, nil, true)
		return
	}
	state := hostdata.SessionStateExited
	var sessionErr *SessionError
	reason, _ := data["reason"].(string)
	if reason != "" {
		state = hostdata.SessionStateFailed
		sessionErr = &SessionError{Code: "bridge_exited", Message: reason}
		s.applyChatActivity(sessionID, incarnationID, s.runtimeHarness(sessionID),
			activity.TerminalError, nil, nil, &reason, false, outcomePtr(activity.OutcomeFailed))
	} else {
		s.applyChatActivity(sessionID, incarnationID, s.runtimeHarness(sessionID),
			activity.TerminalDone, nil, nil, nil, true, outcomePtr(activity.OutcomeCompleted))
	}
	s.finishChatSession(sessionID, incarnationID, state, sessionErr, false)
}

func (s *Service) finishChatSession(sessionID, incarnationID string, state hostdata.SessionState, sessionErr *SessionError, requested bool) {
	store, err := s.mustStore()
	if err != nil {
		return
	}
	ok, err := store.Sessions().MarkTerminal(context.Background(), sessionID, incarnationID, state, nil, requested, sessionErr, s.now())
	if err != nil {
		return
	}
	if !ok {
		// A concurrent path (for example a Stop racing session.exited) may
		// have finalized this incarnation already; still finish its runtime
		// cleanup so a terminal row never leaves a registered runtime, owner
		// binding, or live chat behind.
		if rt := s.runtimeFor(sessionID); rt != nil && rt.incarnationID == incarnationID {
			s.closePrepared(rt)
			s.closeRuntimeChat(context.Background(), rt, rt.chat)
			deleteOwnerBindingForIncarnation(context.Background(), store, sessionID, incarnationID)
			s.clearRuntimeFor(sessionID, incarnationID)
		}
		return
	}
	// The bridge can no longer answer requests from this incarnation.
	_, _ = store.Chat().ExpireSessionRequests(context.Background(), sessionID, incarnationID, s.now())
	// Any turn the session was running ended with it. Failing it here keeps a
	// stopped/restarted session from looking busy in the transcript.
	if openTurns, err := store.Chat().OpenSessionTurns(context.Background(), sessionID, incarnationID); err == nil && len(openTurns) > 0 {
		if err := store.Chat().FailOpenSessionTurns(context.Background(), sessionID, incarnationID,
			"the session ended before the turn finished", s.now()); err == nil {
			data, _ := json.Marshal(map[string]any{"reason": "the session ended before the turn finished"})
			for _, turnID := range openTurns {
				s.publishChatEvent(sessionID, incarnationID, ChatEvent{
					Type: "turn.failed", TurnID: turnID, Data: data,
				}, 0)
			}
		}
	}
	taskState, subagentState := "unverifiable", "unverifiable"
	if requested {
		taskState, subagentState = "idle", "stopped"
	}
	deleteOwnerBindingForIncarnation(context.Background(), store, sessionID, incarnationID)
	settled, settleErr := store.Chat().SettleIncarnationWork(
		context.Background(), sessionID, incarnationID, taskState, subagentState, s.now())
	if settleErr == nil {
		for _, item := range settled {
			s.publishChatEvent(sessionID, incarnationID, ChatEvent{
				Type: item.Kind, TurnID: item.TurnID, Data: json.RawMessage(item.Payload),
			}, 0)
		}
	}
	if rt := s.runtimeFor(sessionID); rt != nil && rt.incarnationID == incarnationID {
		if rt.chatWork != nil {
			rt.chatWork.clear()
			if len(settled) > 0 {
				if state == hostdata.SessionStateFailed {
					failed := activity.OutcomeFailed
					s.applyChatActivity(sessionID, incarnationID, rt.harness,
						activity.TerminalError, nil, nil, nil, false, &failed)
				} else {
					completed := activity.OutcomeCompleted
					s.applyChatActivity(sessionID, incarnationID, rt.harness,
						activity.TerminalDone, nil, nil, nil, false, &completed)
				}
			}
		}
		s.closePrepared(rt)
		s.closeRuntimeChat(context.Background(), rt, rt.chat)
		s.clearRuntimeFor(sessionID, incarnationID)
	}
	updated, err := store.Sessions().Get(context.Background(), sessionID)
	if err != nil {
		return
	}
	s.publishState(updated)
}

func reasoningStartKey(sessionID, turnID string) string {
	return sessionID + "\x00" + turnID
}

// noteReasoningDelta remembers when a thinking block began streaming so its
// completed item can carry a duration like Orca's "Thought for 2s".
func (s *Service) noteReasoningDelta(sessionID, turnID string) {
	if turnID == "" {
		return
	}
	key := reasoningStartKey(sessionID, turnID)
	s.reasoningMu.Lock()
	if _, ok := s.reasoningStarted[key]; !ok {
		s.reasoningStarted[key] = s.now().UnixMilli()
	}
	s.reasoningMu.Unlock()
}

func (s *Service) withReasoningDuration(sessionID string, event ChatEvent, data map[string]any) ChatEvent {
	if event.TurnID == "" {
		return event
	}
	key := reasoningStartKey(sessionID, event.TurnID)
	s.reasoningMu.Lock()
	started, ok := s.reasoningStarted[key]
	if ok {
		delete(s.reasoningStarted, key)
	}
	s.reasoningMu.Unlock()
	if !ok {
		return event
	}
	duration := s.now().UnixMilli() - started
	if duration < 0 {
		duration = 0
	}
	enriched := make(map[string]any, len(data)+1)
	for name, value := range data {
		enriched[name] = value
	}
	enriched["durationMs"] = duration
	raw, err := json.Marshal(enriched)
	if err != nil {
		return event
	}
	event.Data = raw
	return event
}

func (s *Service) clearReasoningStart(sessionID, turnID string) {
	if turnID == "" {
		return
	}
	s.reasoningMu.Lock()
	delete(s.reasoningStarted, reasoningStartKey(sessionID, turnID))
	s.reasoningMu.Unlock()
}

func (s *Service) publishChatEvent(sessionID, incarnationID string, event ChatEvent, ordinal int64) {
	chatEvent := event
	s.events.publish(Event{
		Kind: EventChat, SessionID: sessionID, IncarnationID: incarnationID,
		Chat: &chatEvent, Ordinal: ordinal, At: s.now(),
	})
}

func (s *Service) applyChatActivity(
	sessionID, incarnationID, harnessID string,
	state activity.TerminalState,
	kind *activity.ProgramKind,
	toolName, prompt *string,
	unread bool,
	outcome *activity.Outcome,
) {
	agents, nonAgents := 0, 0
	if rt := s.runtimeFor(sessionID); rt != nil && rt.chatWork != nil {
		agents, nonAgents = rt.chatWork.counts()
	}
	s.activity.ApplyChat(activity.ChatUpdate{
		SessionID: sessionID, IncarnationID: incarnationID, Harness: harnessID,
		State: state, Kind: kind, ToolName: toolName, Prompt: prompt,
		Unread: unread, Outcome: outcome,
		BackgroundAgents: agents, BackgroundNonAgents: nonAgents,
	})
}

func (s *Service) refreshChatWorkActivity(sessionID, incarnationID string, rt *sessionRuntime) {
	if rt == nil || rt.chatWork == nil {
		return
	}
	active, state, outcome, unread := rt.chatWork.snapshot()
	if active {
		s.applyChatActivity(sessionID, incarnationID, rt.harness,
			activity.TerminalWorking, nil, nil, nil, false, nil)
		return
	}
	s.applyChatActivity(sessionID, incarnationID, rt.harness, state,
		nil, nil, nil, unread, outcome)
}

func (s *Service) runtimeHarness(sessionID string) string {
	if rt := s.runtimeFor(sessionID); rt != nil {
		return rt.harness
	}
	return ""
}

func (s *Service) chatPermissionMode(sessionID string) ChatPermissionMode {
	store, err := s.mustStore()
	if err != nil {
		return ChatPermissionFullAccess
	}
	chat, err := store.Chat().GetChatSession(context.Background(), sessionID)
	if err != nil {
		return ChatPermissionFullAccess
	}
	return chat.PermissionMode
}

func (s *Service) setChatTurnState(sessionID, incarnationID, turnID, state string) {
	if turnID == "" {
		return
	}
	store, err := s.mustStore()
	if err != nil {
		return
	}
	_ = store.Chat().SetTurnState(context.Background(), sessionID, incarnationID, turnID, state)
}

func attentionKind(kind activity.ProgramKind) *activity.ProgramKind { return &kind }

func eventData(raw json.RawMessage) map[string]any {
	if len(raw) == 0 {
		return map[string]any{}
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		return map[string]any{}
	}
	return data
}

func cappedChatPayload(raw json.RawMessage) string {
	if len(raw) <= maxChatPayloadBytes {
		return string(raw)
	}
	marker, _ := json.Marshal(map[string]any{
		"truncated":     true,
		"originalBytes": len(raw),
	})
	return string(marker)
}

func combineInstructions(base, extra string) string {
	base = strings.TrimSpace(base)
	extra = strings.TrimSpace(extra)
	if extra == "" {
		return base
	}
	if base == "" {
		return extra
	}
	return base + "\n\n" + extra
}

func chatItemKey(event ChatEvent, data map[string]any) string {
	switch event.Type {
	case "message.completed":
		if id, ok := data["messageId"].(string); ok && id != "" {
			return "message:" + id
		}
		return fmt.Sprintf("message:%s:%d", event.TurnID, event.Seq)
	case "tool.started", "tool.updated", "tool.completed":
		if id, ok := data["toolCallId"].(string); ok && id != "" {
			return "tool:" + id
		}
		return fmt.Sprintf("tool:%s:%d", event.TurnID, event.Seq)
	case "command.output":
		if id, ok := data["toolCallId"].(string); ok && id != "" {
			return "command:" + id
		}
		return fmt.Sprintf("command:%s:%d", event.TurnID, event.Seq)
	case "file.changed":
		if id, ok := data["toolCallId"].(string); ok && id != "" {
			return "file:" + id
		}
		return fmt.Sprintf("file:%s:%d", event.TurnID, event.Seq)
	case "plan.updated":
		return fmt.Sprintf("plan:%s:%d", event.TurnID, event.Seq)
	case "reasoning.completed":
		if id, ok := data["reasoningId"].(string); ok && id != "" {
			return "reasoning:" + id
		}
		return fmt.Sprintf("reasoning:%s:%d", event.TurnID, event.Seq)
	case "context.compacted", "context.compact_failed":
		return fmt.Sprintf("%s:%d", event.Type, event.Seq)
	case "log":
		return fmt.Sprintf("log:%d", event.Seq)
	case "subagent.updated":
		if id, ok := data["id"].(string); ok && id != "" {
			return "subagent:" + id
		}
		return ""
	case "background_task.updated":
		if id, ok := data["id"].(string); ok && id != "" {
			return "background-task:" + id
		}
		return ""
	default:
		return ""
	}
}

func chatScopedAgentID(eventType string, data map[string]any) string {
	if eventType == "subagent.updated" || eventType == "background_task.updated" {
		return ""
	}
	id, _ := data["agentId"].(string)
	return id
}

// PromptChat sends one chat prompt without attachments.
func (s *Service) PromptChat(ctx context.Context, sessionID, text string) (string, error) {
	return s.PromptChatWithAttachments(ctx, sessionID, text, nil)
}

// PromptChatWithAttachments sends one chat prompt and returns the host-owned turn ID.
func (s *Service) PromptChatWithAttachments(ctx context.Context, sessionID, text string, attachments []string) (string, error) {
	return s.PromptChatWithOrigin(ctx, sessionID, text, attachments, "", "")
}

// PromptChatWithOrigin sends one chat prompt tagged with an origin so the
// transcript can present host-initiated turns (for example a worker report).
func (s *Service) PromptChatWithOrigin(ctx context.Context, sessionID, text string, attachments []string, origin, originRef string) (string, error) {
	outcome, err := s.sendChatPrompt(ctx, sessionID, text, attachments, false, origin, originRef)
	if err != nil {
		return "", err
	}
	return outcome.TurnID, nil
}

// startChatTurn creates a durable turn and hands it to the bridge. It is shared
// by direct prompts and host queue dispatch.
func (s *Service) startChatTurn(ctx context.Context, rec hostdata.Session, rt *sessionRuntime, text string, attachmentIDs []string, origin, originRef string) (string, error) {
	turnID := s.opts.NewID("trn_")
	if err := validateGeneratedID("trn_", turnID); err != nil {
		return "", err
	}
	store, err := s.mustStore()
	if err != nil {
		return "", err
	}
	attachmentRecords, err := s.resolveChatAttachmentRecords(ctx, rec.ID, attachmentIDs)
	if err != nil {
		return "", err
	}
	attachmentPaths := make([]string, 0, len(attachmentRecords))
	attachmentRefs := make([]hostdata.ChatTurnAttachment, 0, len(attachmentRecords))
	for _, attachment := range attachmentRecords {
		attachmentPaths = append(attachmentPaths, attachment.Path)
		attachmentRefs = append(attachmentRefs, hostdata.ChatTurnAttachment{
			AttachmentID: attachment.AttachmentID,
			Name:         attachment.Name,
			Mime:         attachment.Mime,
			Size:         attachment.Size,
		})
	}
	attachmentJSON := "[]"
	if len(attachmentRefs) > 0 {
		if data, err := json.Marshal(attachmentRefs); err == nil {
			attachmentJSON = string(data)
		}
	}
	if err := store.Chat().CreateTurn(ctx, hostdata.ChatTurn{
		TurnID: turnID, SessionID: rec.ID, IncarnationID: rec.IncarnationID,
		State: "pending", Prompt: text, AttachmentsJSON: attachmentJSON,
		Origin: origin, OriginRef: originRef, StartedAt: s.now(),
	}); err != nil {
		return "", err
	}
	if err := rt.chat.Prompt(ctx, ChatTurn{
		TurnID: turnID, SessionID: rec.ID, IncarnationID: rec.IncarnationID,
		Prompt: text, Attachments: attachmentPaths,
	}); err != nil {
		_ = store.Chat().FinishTurn(ctx, rec.ID, rec.IncarnationID, turnID,
			"failed", "", "prompt_failed", err.Error(), "", s.now())
		s.applyChatActivity(rec.ID, rec.IncarnationID, rec.Harness,
			activity.TerminalError, nil, nil, nil, false, outcomePtr(activity.OutcomeFailed))
		return "", err
	}
	if len(attachmentIDs) > 0 {
		_ = store.Chat().MarkAttachmentsSent(ctx, rec.ID, attachmentIDs)
	}
	if rt := s.runtimeFor(rec.ID); rt != nil && rt.chatWork != nil {
		rt.chatWork.setTurnActive(true)
	}
	s.applyChatActivity(rec.ID, rec.IncarnationID, rec.Harness,
		activity.TerminalWorking, nil, nil, &text, false, nil)
	return turnID, nil
}

// HandoffChatToTerminal stops a chat and reopens its provider conversation in
// a terminal session on the same worktree.
func (s *Service) HandoffChatToTerminal(ctx context.Context, sessionID string) (LaunchResult, error) {
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return LaunchResult{}, ErrSessionNotFound
		}
		return LaunchResult{}, err
	}
	if rec.Kind != KindChat {
		return LaunchResult{}, ErrNotChatSession
	}
	if rec.BotID != "" {
		return LaunchResult{}, ErrChatHandoffUnavailable
	}
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	chat, err := store.Chat().GetChatSession(ctx, rec.ID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return LaunchResult{}, ErrChatHandoffUnavailable
		}
		return LaunchResult{}, err
	}
	if strings.TrimSpace(chat.ProviderHandle) == "" {
		return LaunchResult{}, fmt.Errorf("%w: the agent has not reported a conversation yet", ErrChatHandoffUnavailable)
	}
	if rec.State.Active() || rec.State == StateStarting {
		if _, err := s.Stop(ctx, rec.ID); err != nil {
			return LaunchResult{}, fmt.Errorf("%w: %v", ErrChatHandoffUnavailable, err)
		}
	}
	return s.Create(ctx, CreateRequest{
		WorktreeID: rec.WorktreeID, Title: rec.Title, Kind: KindTerminal,
		Harness: rec.Harness, ProviderID: rec.ProviderID, ResumeToken: chat.ProviderHandle,
	})
}

// ChatCommands lists slash commands and skills from the live agent.
func (s *Service) ChatCommands(ctx context.Context, sessionID string) ([]ChatCommand, error) {
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	info, ok := s.chatAdapter(rec.Harness)
	if !ok || !info.Commands {
		return nil, ErrChatCommandsUnsupported
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.incarnationID != rec.IncarnationID || rt.chat == nil {
		return nil, ErrChatUnavailable
	}
	return rt.chat.Commands(ctx)
}

// CancelChatTurn cancels one active chat turn.
func (s *Service) CancelChatTurn(ctx context.Context, sessionID, turnID string) error {
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrSessionNotFound
		}
		return err
	}
	if rec.Kind != KindChat {
		return ErrNotChatSession
	}
	if rec.State != StateLive {
		return ErrChatTurnNotActive
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.chat == nil || rt.incarnationID != rec.IncarnationID {
		return ErrChatTurnNotActive
	}
	return rt.chat.Cancel(ctx, turnID)
}

// RespondChatPermission answers a pending permission request.
func (s *Service) RespondChatPermission(ctx context.Context, sessionID, requestID, decision string) error {
	if decision != "allow" && decision != "always" && decision != "deny" {
		return fmt.Errorf("%w: invalid permission decision", ErrInvalidRequest)
	}
	return s.respondChat(ctx, sessionID, ChatResponse{
		RequestID: requestID, Kind: "permission", Decision: decision,
	})
}

// RespondChatQuestion answers a pending question request.
func (s *Service) RespondChatQuestion(ctx context.Context, sessionID, requestID string, answers []string) error {
	return s.respondChat(ctx, sessionID, ChatResponse{
		RequestID: requestID, Kind: "question", Answers: answers,
	})
}

func (s *Service) respondChat(ctx context.Context, sessionID string, response ChatResponse) error {
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrSessionNotFound
		}
		return err
	}
	if rec.Kind != KindChat {
		return ErrNotChatSession
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.chat == nil || rt.incarnationID != rec.IncarnationID {
		return ErrChatUnavailable
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	requests, err := store.Chat().PendingRequests(ctx, sessionID, rec.IncarnationID)
	if err != nil {
		return err
	}
	found := false
	for _, request := range requests {
		if request.RequestID == response.RequestID && request.Kind == response.Kind {
			found = true
			break
		}
	}
	if !found {
		if _, err := store.Chat().GetChatRequest(ctx, sessionID, rec.IncarnationID, response.RequestID); err == nil {
			return ErrChatRequestResolved
		}
		return ErrChatRequestNotFound
	}
	if err := rt.chat.Respond(ctx, response); err != nil {
		return err
	}
	return nil
}

// AppendChatActivity writes a compact worker receipt turn into a chat without
// prompting the model, then publishes a transcript refresh event.
func (s *Service) AppendChatActivity(ctx context.Context, sessionID, originRef string, payload json.RawMessage) error {
	if ctx == nil {
		return fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if strings.TrimSpace(sessionID) == "" || len(payload) == 0 {
		return fmt.Errorf("%w: session and payload are required", ErrInvalidRequest)
	}
	if len(payload) > maxChatPayloadBytes {
		return fmt.Errorf("%w: activity payload is too large", ErrInvalidRequest)
	}
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrSessionNotFound
		}
		return err
	}
	if rec.Kind != KindChat {
		return ErrNotChatSession
	}
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	if _, err := store.Chat().GetChatSession(ctx, rec.ID); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrNotChatSession
		}
		return err
	}
	turnID := s.opts.NewID("trn_")
	if err := validateGeneratedID("trn_", turnID); err != nil {
		return err
	}
	now := s.now()
	incarnation := rec.IncarnationID
	if incarnation == "" {
		incarnation = "activity"
	}
	if err := store.Chat().CreateTurn(ctx, hostdata.ChatTurn{
		TurnID: turnID, SessionID: rec.ID, IncarnationID: incarnation,
		State: "completed", Prompt: string(payload), Origin: "worker_event",
		OriginRef: originRef, StartedAt: now, EndedAt: &now,
	}); err != nil {
		return err
	}
	s.publishChatEvent(rec.ID, incarnation, ChatEvent{Type: "transcript.changed"}, 0)
	return nil
}

// ChatHistory returns a page of durable chat state plus live streaming status.
func (s *Service) ChatHistory(ctx context.Context, sessionID string, before int64, limit int) (ChatHistoryPage, error) {
	if ctx == nil {
		return ChatHistoryPage{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ChatHistoryPage{}, ErrSessionNotFound
		}
		return ChatHistoryPage{}, err
	}
	if rec.Kind != KindChat {
		return ChatHistoryPage{}, ErrNotChatSession
	}
	store, err := s.mustStore()
	if err != nil {
		return ChatHistoryPage{}, err
	}
	items, hasMore, err := store.Chat().Items(ctx, sessionID, before, limit)
	if err != nil {
		return ChatHistoryPage{}, err
	}
	turns, err := store.Chat().Turns(ctx, sessionID)
	if err != nil {
		return ChatHistoryPage{}, err
	}
	requests, err := store.Chat().Requests(ctx, sessionID)
	if err != nil {
		return ChatHistoryPage{}, err
	}
	var streaming *ChatStreaming
	if rt := s.runtimeFor(sessionID); rt != nil && rt.chat != nil && rt.incarnationID == rec.IncarnationID {
		if provider, ok := rt.chat.(interface{ Streaming() ChatStreaming }); ok {
			value := provider.Streaming()
			if value.Text != "" {
				streaming = &value
			}
		}
	}
	supportsTaskStop := false
	if rt := s.runtimeFor(sessionID); rt != nil && rt.chat != nil && rt.incarnationID == rec.IncarnationID {
		_, supportsTaskStop = rt.chat.(ChatBackgroundTaskStopper)
	}
	return ChatHistoryPage{
		Turns: turns, Items: items, Requests: requests, Streaming: streaming,
		HasMore: hasMore, SupportsTaskStop: supportsTaskStop,
	}, nil
}

// ChatSubagentHistory returns one subagent's own transcript.
func (s *Service) ChatSubagentHistory(ctx context.Context, sessionID, agentID string, before int64, limit int) (ChatSubagentHistoryPage, error) {
	if ctx == nil {
		return ChatSubagentHistoryPage{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		return ChatSubagentHistoryPage{}, err
	}
	if rec.Kind != KindChat {
		return ChatSubagentHistoryPage{}, ErrNotChatSession
	}
	store, err := s.mustStore()
	if err != nil {
		return ChatSubagentHistoryPage{}, err
	}
	items, hasMore, err := store.Chat().SubagentItems(ctx, sessionID, agentID, before, limit)
	if err != nil {
		return ChatSubagentHistoryPage{}, err
	}
	return ChatSubagentHistoryPage{Items: items, HasMore: hasMore}, nil
}

// StopBackgroundTask stops one background task, or all live tasks when taskID is empty.
func (s *Service) StopBackgroundTask(ctx context.Context, sessionID, taskID string) error {
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		return err
	}
	if rec.Kind != KindChat {
		return ErrNotChatSession
	}
	rt := s.runtimeFor(sessionID)
	if rt == nil || rt.chat == nil || rt.incarnationID != rec.IncarnationID {
		return ErrChatUnavailable
	}
	stopper, ok := rt.chat.(ChatBackgroundTaskStopper)
	if !ok {
		return ErrBackgroundTaskUnsupported
	}
	return stopper.StopBackgroundTask(ctx, taskID)
}

// UpdateChatPermissionMode changes a chat's permission mode.
func (s *Service) UpdateChatPermissionMode(ctx context.Context, sessionID string, mode ChatPermissionMode) (ChatPermissionMode, error) {
	rec, err := s.get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return "", ErrSessionNotFound
		}
		return "", err
	}
	if rec.Kind != KindChat {
		return "", ErrNotChatSession
	}
	if s.chat != nil {
		if err := s.chat.Start(ctx); err != nil {
			return "", fmt.Errorf("%w: %v", ErrChatUnavailable, err)
		}
	}
	mode = normalizeChatPermission(mode)
	if !validPermissionMode(mode) {
		return "", fmt.Errorf("%w: unknown permission mode %q", ErrInvalidRequest, mode)
	}
	info, ok := s.chatAdapter(rec.Harness)
	if !ok || !chatPermissionSupported(info, mode) {
		return "", fmt.Errorf("%w: %s", ErrUnsupportedPermissionMode, mode)
	}
	if info.PermissionModeControl == ChatPermissionNone {
		return "", fmt.Errorf("%w: %s has no selectable permission modes", ErrUnsupportedPermissionMode, rec.Harness)
	}
	store, err := s.mustStore()
	if err != nil {
		return "", err
	}
	if err := store.Chat().SetPermissionMode(ctx, sessionID, mode); err != nil {
		return "", err
	}
	rt := s.runtimeFor(sessionID)
	if rt != nil && rt.chat != nil && rt.incarnationID == rec.IncarnationID {
		result, err := rt.chat.SetPermissionMode(ctx, mode)
		if err != nil {
			return "", err
		}
		if mode == ChatPermissionFullAccess {
			_ = s.resolvePendingPermissions(ctx, sessionID, rec.IncarnationID, rt.chat)
			if result.Mode != mode {
				return result.Mode, nil
			}
			return result.Mode, nil
		}
		if !result.Applied {
			return result.Mode, nil
		}
		return result.Mode, nil
	}
	return mode, nil
}

func (s *Service) resolvePendingPermissions(ctx context.Context, sessionID, incarnationID string, chat ChatSession) error {
	store, err := s.mustStore()
	if err != nil {
		return err
	}
	requests, err := store.Chat().PendingRequests(ctx, sessionID, incarnationID)
	if err != nil {
		return err
	}
	for _, request := range requests {
		if request.Kind != "permission" {
			continue
		}
		if err := chat.Respond(ctx, ChatResponse{
			RequestID: request.RequestID, Kind: "permission", Decision: "allow",
		}); err != nil {
			return err
		}
	}
	return nil
}

func outcomePtr(value activity.Outcome) *activity.Outcome { return &value }
