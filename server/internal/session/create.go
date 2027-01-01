package session

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/approval"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/harness/trust"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

const (
	stageProvider = "provider-materialize"
	stageActivity = "activity-prepare"
	stageSpawn    = "spawn"
)

// Create launches a new session on an existing ready worktree. It performs no
// Git operations; the worktree is owned by workspace.
func (s *Service) Create(ctx context.Context, req CreateRequest) (LaunchResult, error) {
	if ctx == nil {
		return LaunchResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	if req.Harness == "" || (req.WorktreeID == "" && req.BotID == "") {
		return LaunchResult{}, fmt.Errorf("%w: Harness and one of WorktreeID or BotID are required", ErrInvalidRequest)
	}
	if req.WorktreeID != "" && req.BotID != "" {
		return LaunchResult{}, fmt.Errorf("%w: WorktreeID and BotID are mutually exclusive", ErrInvalidRequest)
	}
	approvalMode := approval.Normalize(req.ApprovalMode)
	kind := normalizeChatKind(req.Kind)
	if req.BotID != "" {
		if kind != KindChat || req.Harness == ShellHarness {
			return LaunchResult{}, fmt.Errorf("%w: bot sessions must be chat sessions", ErrInvalidRequest)
		}
	}
	permissionMode := normalizeChatPermission(req.PermissionMode)
	if req.Harness == ShellHarness {
		return s.createShell(ctx, req, kind, approvalMode)
	}
	if req.Cwd != "" {
		return LaunchResult{}, fmt.Errorf("%w: cwd is only supported for shell sessions", ErrInvalidRequest)
	}
	if kind == KindChat {
		if s.chat == nil {
			return LaunchResult{}, ErrChatUnavailable
		}
		if err := s.chat.Start(ctx); err != nil {
			return LaunchResult{}, fmt.Errorf("%w: %v", ErrChatUnavailable, err)
		}
		info, ok := s.chatAdapter(req.Harness)
		if !ok {
			return LaunchResult{}, fmt.Errorf("%w: %s", ErrChatUnavailable, req.Harness)
		}
		if !chatPermissionSupported(info, permissionMode) {
			return LaunchResult{}, fmt.Errorf("%w: %s", ErrUnsupportedPermissionMode, permissionMode)
		}
	}
	if kind == KindTerminal {
		if !approval.Valid(approvalMode) {
			return LaunchResult{}, fmt.Errorf("%w: unknown approval mode %q", ErrInvalidRequest, req.ApprovalMode)
		}
		if approvalMode == approval.ModeUnattended && !approval.Supports(req.Harness) {
			return LaunchResult{}, fmt.Errorf("%w: %s does not support starting without prompts", ErrInvalidRequest, req.Harness)
		}
	}
	target := WorktreeTarget{}
	var instructions string
	manageBots := false
	if req.BotID != "" {
		var botTarget BotWorkspaceTarget
		if req.GroupID != "" {
			if s.opts.Groups == nil {
				return LaunchResult{}, fmt.Errorf("%w: group workspace resolver is unavailable", ErrInvalidRequest)
			}
			roomName := strings.TrimSpace(req.GroupRoomName)
			if roomName == "" {
				roomName = groupRoomNameFromTitle(req.Title, "")
			}
			botTarget, err = s.opts.Groups.ResolveGroupWorkspace(ctx, req.GroupID, req.BotID, roomName)
		} else {
			if s.opts.Bots == nil {
				return LaunchResult{}, fmt.Errorf("%w: bot workspace resolver is unavailable", ErrInvalidRequest)
			}
			botTarget, err = s.opts.Bots.ResolveBotWorkspace(ctx, req.BotID)
		}
		if err != nil {
			return LaunchResult{}, err
		}
		if botTarget.Path == "" || !filepath.IsAbs(botTarget.Path) {
			return LaunchResult{}, fmt.Errorf("%w: invalid bot workspace path", ErrInvalidRequest)
		}
		target = WorktreeTarget{ID: req.BotID, Path: botTarget.Path}
		instructions = botTarget.Instructions
		manageBots = botTarget.ManageBots
	} else {
		target, err = s.opts.Worktrees.ResolveForSession(ctx, req.WorktreeID)
		if err != nil {
			return LaunchResult{}, err
		}
		if target.ID == "" || target.Path == "" || !filepath.IsAbs(target.Path) {
			return LaunchResult{}, fmt.Errorf("%w: invalid worktree target", ErrInvalidRequest)
		}
	}
	def, detection, err := s.detect(ctx, req.Harness)
	if err != nil {
		return LaunchResult{}, err
	}
	// An empty provider means the session runs on the machine's own CLI
	// configuration; only an explicit provider is resolved and injected.
	var providerCfg provider.Config
	var providerPlan *provider.Plan
	if req.ProviderID != "" {
		providerCfg, providerPlan, err = s.resolveProvider(ctx, req.Harness, req.ProviderID)
		if err != nil {
			return LaunchResult{}, err
		}
	}
	if err := s.prepareTrust(ctx, req.Harness, target.Path, approvalMode); err != nil {
		return LaunchResult{}, err
	}
	sessionID := s.opts.NewID("ses_")
	incarnationID := s.opts.NewID("inc_")
	if err := validateGeneratedID("ses_", sessionID); err != nil {
		return LaunchResult{}, err
	}
	if err := validateGeneratedID("inc_", incarnationID); err != nil {
		return LaunchResult{}, err
	}
	var resumeToken string
	var createArgs []string
	if token := strings.TrimSpace(req.ResumeToken); token != "" {
		if len(token) > 512 || strings.ContainsAny(token, "\x00\r\n") {
			return LaunchResult{}, fmt.Errorf("%w: invalid resume token", ErrInvalidRequest)
		}
		resumeToken = token
		createArgs, err = resumeArgs(def, token)
		if err != nil {
			return LaunchResult{}, err
		}
	} else if def.AssignsResumeToken {
		resumeToken = s.opts.NewID("cnv_")
		if err := validateGeneratedID("cnv_", resumeToken); err != nil {
			return LaunchResult{}, err
		}
		createArgs, err = def.CreatePlan(resumeToken)
		if err != nil {
			return LaunchResult{}, err
		}
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = strings.TrimSpace(def.Label)
	}
	if title == "" {
		title = "Session"
	}
	title = truncateTitle(title)
	now := s.now()
	rec := hostdata.Session{
		ID: sessionID, BotID: req.BotID, GroupID: req.GroupID, BotHome: req.BotHome,
		Title: title, Kind: kind, Harness: req.Harness,
		ProviderID: req.ProviderID, ApprovalMode: approvalMode,
		State:         hostdata.SessionStateStarting,
		IncarnationID: incarnationID, ResumeToken: resumeToken,
		CreatedAt: now, UpdatedAt: now,
	}
	if req.BotID == "" {
		rec.WorktreeID = target.ID
	}
	if err := store.WithTx(ctx, func(tx *hostdata.Tx) error {
		if req.BotID != "" {
			if _, err := tx.CreateBotSession(ctx, rec); err != nil {
				return err
			}
		} else if _, err := tx.CreateSessionIfWorktreeReady(ctx, rec); err != nil {
			return err
		}
		if kind == KindChat {
			return tx.Chat().InsertChatSession(ctx, hostdata.ChatSession{
				SessionID: sessionID, PermissionMode: permissionMode, Model: req.Model,
			})
		}
		return nil
	}); err != nil {
		switch {
		case errors.Is(err, hostdata.ErrWorktreeNotReady):
			return LaunchResult{}, fmt.Errorf("%w: %v", ErrWorktreeNotReady, err)
		case errors.Is(err, hostdata.ErrNotFound) && req.BotID != "":
			return LaunchResult{}, ErrBotNotFound
		case errors.Is(err, hostdata.ErrNotFound):
			return LaunchResult{}, ErrWorktreeNotFound
		default:
			return LaunchResult{}, err
		}
	}
	cols, rows := defaultDimensions(req.Cols, req.Rows)
	if kind == KindChat {
		model := strings.TrimSpace(req.Model)
		if model == "" && req.ProviderID != "" {
			model = providerCfg.Model
		}
		return s.launchChat(ctx, rec, target.Path, def, detection, providerCfg, providerPlan, model, permissionMode, "", instructions, manageBots, cols, rows)
	}
	return s.launch(ctx, rec, target.Path, def, detection, providerCfg, providerPlan, createArgs, cols, rows)
}

func (s *Service) launch(ctx context.Context, rec hostdata.Session, worktreePath string, def harness.Definition, detection harness.Detection, providerCfg provider.Config, providerPlan *provider.Plan, extraArgs []string, cols, rows uint16) (LaunchResult, error) {
	// Machine configuration launches the harness with no provider overlay: the
	// CLI's own login, settings and environment apply.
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
	env, err := s.prepareEnv(def, rec, providerSpec)
	if err != nil {
		closeProvider()
		return s.failLaunch(ctx, rec, stageProvider, err)
	}
	if s.opts.TerminalOwner != nil {
		argv := composeArgs(detection, providerSpec, approval.Args(rec.Harness, rec.ApprovalMode), extraArgs, nil)
		spec := TerminalOwnerSpec{
			SessionID: rec.ID, IncarnationID: rec.IncarnationID,
			Argv: argv, Dir: worktreePath, Env: env, Cols: cols, Rows: rows,
			Activity: &activity.Spec{
				SessionID: rec.ID, IncarnationID: rec.IncarnationID, Harness: rec.Harness,
				Version: detection.Version, Capabilities: activityCapabilities(def), Env: env,
			},
		}
		ptySession, spawnErr := s.opts.TerminalOwner.SpawnTerminal(ctx, spec)
		if spawnErr != nil {
			closeProvider()
			return s.failLaunch(ctx, rec, stageSpawn, spawnErr)
		}
		rt := &sessionRuntime{
			pty: ptySession, incarnationID: rec.IncarnationID, harness: rec.Harness,
			providerClean: closeProvider,
		}
		s.setRuntime(rec.ID, rt)
		if ok, err := s.launchTerminalLive(ctx, rec, ptySession, rt); !ok {
			return LaunchResult{}, err
		}
		updated, err := s.get(ctx, rec.ID)
		if err != nil {
			return LaunchResult{}, err
		}
		s.publishState(updated)
		return LaunchResult{Session: s.snapshot(updated)}, nil
	}
	prepared, err := s.activity.Prepare(activity.Spec{
		SessionID: rec.ID, IncarnationID: rec.IncarnationID, Harness: rec.Harness,
		Version: detection.Version, Capabilities: activityCapabilities(def), Env: env,
	})
	if err != nil {
		closeProvider()
		return s.failLaunch(ctx, rec, stageActivity, err)
	}
	argv := composeArgs(
		detection,
		providerSpec,
		approval.Args(rec.Harness, rec.ApprovalMode),
		extraArgs,
		prepared.Args,
	)
	ptySession, err := s.pty.Create(ptyx.Spec{
		ID: rec.IncarnationID, Argv: argv, Dir: worktreePath,
		Env: prepared.Env, Cols: cols, Rows: rows, Observer: prepared.Observer,
	})
	if err != nil {
		if prepared.Close != nil {
			_ = prepared.Close()
		}
		closeProvider()
		return s.failLaunch(ctx, rec, stageSpawn, err)
	}
	rt := &sessionRuntime{
		pty: ptySession, prepared: &prepared, incarnationID: rec.IncarnationID, harness: rec.Harness,
		providerClean: closeProvider,
	}
	s.setRuntime(rec.ID, rt)
	if ok, err := s.launchTerminalLive(ctx, rec, ptySession, rt); !ok {
		return LaunchResult{}, err
	}
	updated, err := s.get(ctx, rec.ID)
	if err != nil {
		return LaunchResult{}, err
	}
	s.publishState(updated)
	return LaunchResult{Session: s.snapshot(updated), Warnings: append([]string(nil), prepared.Warnings...)}, nil
}

// terminalProcessExit is implemented by terminal sessions that own a local
// process (ptyx.Session). It reports the process's own exit synchronously,
// without waiting for the asynchronous session monitor that closes Done only
// after the reader has drained.
type terminalProcessExit interface {
	ProcessExited() (ptyx.ExitStatus, bool)
}

// terminalExitSettle bounds how long a failed launch waits for the session
// finalizer to publish its definitive status after the process has exited.
// It covers the monitor's drain bounds (exitDrain plus the two read timeouts)
// on platforms that close the console before closing the PTY.
const terminalExitSettle = 3 * time.Second

// launchTerminalLive transitions a freshly spawned terminal incarnation to live
// and only then starts watching it. If the transition fails, or the process
// has already exited, the launch is finalized with the row's real outcome and
// the terminal process is removed.
func (s *Service) launchTerminalLive(ctx context.Context, rec hostdata.Session, ptySession TerminalSession, rt *sessionRuntime) (bool, error) {
	ok, err := s.storeMarkLive(ctx, rec.ID, rec.IncarnationID)
	if err != nil || !ok {
		return false, s.failTerminalLaunch(ctx, rec, rt, err)
	}
	if status, exited := terminalLaunchExit(ptySession); exited {
		s.finalizeExit(rec.ID, rec.IncarnationID, status)
		return false, s.failTerminalLaunch(ctx, rec, rt, nil)
	}
	select {
	case <-ptySession.Done():
		status, _ := ptySession.ExitStatus()
		s.finalizeExit(rec.ID, rec.IncarnationID, status)
		return false, s.failTerminalLaunch(ctx, rec, rt, nil)
	default:
	}
	// Record the owner binding before the watcher starts so an exit that races
	// the launch cannot delete the binding and then have it re-created.
	s.recordOwnerRuntime(ctx, rec.ID, rec.IncarnationID, rt)
	go s.watchExit(rec.ID, rec.IncarnationID, ptySession)
	return true, nil
}

// terminalLaunchExit reports a child that had already exited before the launch
// decision, with the status to record. The decision comes from the process
// wait state rather than Done: an exited process can still have an open Done
// while the session monitor drains output, and treating that as live would
// report a successful launch for a process that is already gone. Once the
// process has exited, the session's final status is preferred because it also
// carries any read failure; it is awaited only for a bounded time.
func terminalLaunchExit(ptySession TerminalSession) (ptyx.ExitStatus, bool) {
	exiter, supported := ptySession.(terminalProcessExit)
	if !supported {
		return ptyx.ExitStatus{}, false
	}
	status, exited := exiter.ProcessExited()
	if !exited {
		return ptyx.ExitStatus{}, false
	}
	timer := time.NewTimer(terminalExitSettle)
	defer timer.Stop()
	select {
	case <-ptySession.Done():
		if final, ok := ptySession.ExitStatus(); ok {
			return final, true
		}
	case <-timer.C:
	}
	return status, true
}

func (s *Service) failTerminalLaunch(ctx context.Context, rec hostdata.Session, rt *sessionRuntime, transitionErr error) error {
	s.removeTerminalProcess(ctx, rec.ID, rec.IncarnationID, rt)
	s.clearRuntimeFor(rec.ID, rec.IncarnationID)
	s.closePrepared(rt)
	_, launchErr := s.failLaunch(ctx, rec, stageSpawn, s.launchFailureCause(ctx, rec, transitionErr))
	return launchErr
}

func (s *Service) storeMarkLive(ctx context.Context, id, incarnationID string) (bool, error) {
	store, err := s.mustStore()
	if err != nil {
		return false, err
	}
	return store.Sessions().MarkLive(ctx, id, incarnationID, s.now())
}

func (s *Service) failLaunch(ctx context.Context, rec hostdata.Session, stage string, cause error) (LaunchResult, error) {
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	current, getErr := store.Sessions().Get(ctx, rec.ID)
	switch {
	case getErr == nil && current.IncarnationID == rec.IncarnationID && current.State.Terminal():
		// The row already reached a terminal state with the real outcome; its
		// stored error wins over any synthetic launch error and is never
		// overwritten.
		if stored := storedSessionError(current); stored != nil {
			cause = stored
		}
	case getErr == nil && current.IncarnationID == rec.IncarnationID:
		serr := sanitizeError(cause)
		_, _ = store.Sessions().MarkTerminal(ctx, rec.ID, rec.IncarnationID,
			hostdata.SessionStateFailed, nil, false, serr, s.now())
	}
	updated, getErr := store.Sessions().Get(ctx, rec.ID)
	if getErr == nil {
		s.publishState(updated)
	}
	return LaunchResult{}, &LaunchError{SessionID: rec.ID, Stage: stage, Err: cause}
}

// launchFailureCause chooses the cause reported for a launch that could not
// reach live. A terminal row's stored error is the real cause and always takes
// precedence; a synthetic message is only used when the row has none.
func (s *Service) launchFailureCause(ctx context.Context, rec hostdata.Session, transitionErr error) error {
	updated, err := s.get(ctx, rec.ID)
	if err == nil && updated.IncarnationID == rec.IncarnationID {
		if updated.State.Terminal() {
			if stored := storedSessionError(updated); stored != nil {
				return stored
			}
		}
		if transitionErr == nil {
			return fmt.Errorf("session: session ended during launch: state=%s", updated.State)
		}
	}
	if transitionErr != nil {
		return transitionErr
	}
	if err != nil {
		return fmt.Errorf("session: launch state is unavailable: %v", err)
	}
	return errors.New("session: session ended during launch")
}

func storedSessionError(rec hostdata.Session) error {
	if rec.Error == nil || strings.TrimSpace(rec.Error.Message) == "" {
		return nil
	}
	return errors.New(rec.Error.Message)
}

func (s *Service) get(ctx context.Context, id string) (hostdata.Session, error) {
	store, err := s.mustStore()
	if err != nil {
		return hostdata.Session{}, err
	}
	return store.Sessions().Get(ctx, id)
}

func (s *Service) prepareTrust(ctx context.Context, harness, worktreePath, approvalMode string) error {
	if s.opts.WorkspaceTrust == nil {
		return nil
	}
	err := s.opts.WorkspaceTrust.Prepare(ctx, trust.Request{
		Harness: harness, WorktreePath: worktreePath,
	})
	if err == nil {
		return nil
	}
	if approvalMode == approval.ModeUnattended {
		return fmt.Errorf("%w: %v", ErrTrustFailed, err)
	}
	s.opts.Warnf("workspace trust: %v", err)
	return nil
}

func truncateTitle(title string) string {
	if utf8.RuneCountInString(title) <= 200 {
		return title
	}
	runes := []rune(title)
	return string(runes[:200])
}
