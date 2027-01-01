// Package agentbridge implements the host side of icode-bridge. It owns the
// bridge process and live per-session runtimes; durable session state remains
// in internal/session and hostdata.
package agentbridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/bridgewire"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

const bridgeSessionExistsCode = -32004

type Options struct {
	Command []string
	Env     []string
	Logger  *slog.Logger
}

type Supervisor struct {
	opts   Options
	logger *slog.Logger

	startMu  sync.Mutex
	mu       sync.Mutex
	client   *bridgewire.Client
	adapter  []session.ChatAdapterInfo
	runtime  map[string]*chatRuntime
	closed   bool
	failures int
	nextTry  time.Time
}

func New(opts Options) *Supervisor {
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	return &Supervisor{
		opts:    opts,
		logger:  logger,
		runtime: make(map[string]*chatRuntime),
	}
}

func (s *Supervisor) Start(ctx context.Context) error {
	_, err := s.ensureStarted(ctx)
	return err
}

func (s *Supervisor) ensureStarted(ctx context.Context) (*bridgewire.Client, error) {
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	client := s.client
	closed := s.closed
	s.mu.Unlock()
	if closed {
		return nil, session.ErrChatUnavailable
	}
	if client != nil {
		return client, nil
	}
	if len(s.opts.Command) == 0 {
		return nil, session.ErrChatUnavailable
	}
	s.mu.Lock()
	failures := s.failures
	nextTry := s.nextTry
	s.mu.Unlock()
	if failures > 0 && !nextTry.IsZero() && time.Now().Before(nextTry) {
		return nil, fmt.Errorf("%w: bridge restart backoff", session.ErrChatUnavailable)
	}
	client, err := bridgewire.Start(ctx, bridgewire.Options{
		Command: s.opts.Command,
		Env:     s.opts.Env,
		Logger:  s.logger,
		Handlers: bridgewire.Handlers{
			Event:   s.handleEvent,
			Request: s.handleRequest,
			Exit:    s.handleExit,
			Log: func(message string) {
				s.logger.Debug("bridge", "message", message)
			},
		},
	})
	if err != nil {
		s.recordFailure()
		return nil, fmt.Errorf("%w: %v", session.ErrChatUnavailable, err)
	}
	var initialized bridgewire.InitializeResult
	initCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	err = client.Call(initCtx, "initialize", map[string]any{
		"protocol":    bridgewire.ProtocolVersion,
		"hostVersion": "icodelet",
	}, &initialized)
	cancel()
	if err != nil {
		_ = client.Close()
		s.recordFailure()
		return nil, fmt.Errorf("%w: %v", session.ErrChatUnavailable, err)
	}
	if initialized.Protocol != bridgewire.ProtocolVersion {
		_ = client.Close()
		s.recordFailure()
		return nil, fmt.Errorf("%w: bridge protocol %d", session.ErrChatUnavailable, initialized.Protocol)
	}
	adapters := make([]session.ChatAdapterInfo, 0, len(initialized.Adapters))
	for _, adapter := range initialized.Adapters {
		modes := make([]session.ChatPermissionMode, 0, len(adapter.PermissionModes))
		for _, mode := range adapter.PermissionModes {
			modes = append(modes, session.ChatPermissionMode(mode))
		}
		adapters = append(adapters, session.ChatAdapterInfo{
			Harness:               adapter.Harness,
			PermissionModes:       modes,
			PermissionModeControl: session.ChatPermissionModeControl(adapter.PermissionModeControl),
			Steer:                 adapter.Capabilities.Steer,
			Questions:             adapter.Capabilities.Questions,
			Images:                adapter.Capabilities.Images,
			Models:                adapter.Capabilities.Models,
			Commands:              adapter.Capabilities.Commands,
			Instructions:          adapter.Capabilities.Instructions,
		})
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		_ = client.Close()
		return nil, session.ErrChatUnavailable
	}
	select {
	case <-client.Done():
		s.noteFailureLocked()
		s.mu.Unlock()
		_ = client.Close()
		return nil, fmt.Errorf("%w: bridge exited during initialization", session.ErrChatUnavailable)
	default:
	}
	s.client = client
	s.adapter = adapters
	s.failures = 0
	s.nextTry = time.Time{}
	s.mu.Unlock()
	s.logger.Info("bridge initialized", "adapters", len(adapters))
	return client, nil
}

func (s *Supervisor) recordFailure() {
	s.mu.Lock()
	s.noteFailureLocked()
	s.mu.Unlock()
}

// noteFailureLocked records a spawn or crash failure and sets a bounded
// exponential backoff before the next spawn.
func (s *Supervisor) noteFailureLocked() {
	s.failures++
	shift := s.failures - 1
	if shift > 5 {
		shift = 5
	}
	delay := time.Second << shift
	if delay > 30*time.Second {
		delay = 30 * time.Second
	}
	s.nextTry = time.Now().Add(delay)
}

func (s *Supervisor) Adapters() []session.ChatAdapterInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]session.ChatAdapterInfo, len(s.adapter))
	copy(out, s.adapter)
	for index := range out {
		out[index].PermissionModes = append([]session.ChatPermissionMode(nil), out[index].PermissionModes...)
	}
	return out
}

func (s *Supervisor) Open(ctx context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	client, err := s.ensureStarted(ctx)
	if err != nil {
		return nil, err
	}
	info, ok := s.adapterFor(req.Harness)
	if !ok {
		return nil, fmt.Errorf("%w: %s", session.ErrChatUnavailable, req.Harness)
	}
	created, err := s.create(ctx, client, info, req, false)
	if err != nil {
		return nil, err
	}
	return created, nil
}

func (s *Supervisor) Resume(ctx context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	client, err := s.ensureStarted(ctx)
	if err != nil {
		return nil, err
	}
	info, ok := s.adapterFor(req.Harness)
	if !ok {
		return nil, fmt.Errorf("%w: %s", session.ErrChatUnavailable, req.Harness)
	}
	created, err := s.create(ctx, client, info, req, true)
	if err != nil {
		return nil, err
	}
	return created, nil
}

func (s *Supervisor) create(
	ctx context.Context,
	client *bridgewire.Client,
	info session.ChatAdapterInfo,
	req session.ChatOpenRequest,
	resume bool,
) (*chatRuntime, error) {
	params := bridgewire.SessionCreateParams{
		SessionID: req.SessionID,
		Harness:   req.Harness,
		Title:     req.Title,
		Launch: bridgewire.LaunchSpec{
			Program: req.Launch.Program,
			Args:    req.Launch.Args,
			Env:     req.Launch.Env,
			Cwd:     req.Launch.Cwd,
		},
		Model:          req.Model,
		Effort:         req.Effort,
		PermissionMode: bridgewire.PermissionMode(req.PermissionMode),
		Instructions:   req.Instructions,
	}
	var result bridgewire.SessionCreatedResult
	if err := s.callCreate(ctx, client, params, resume, req.ProviderHandle, &result); err != nil {
		return nil, err
	}
	rt := newChatRuntime(s, client, req.SessionID, req.IncarnationID, info, result.ProviderHandle)
	if old := s.runtimeFor(req.SessionID); old != nil && old != rt {
		_ = old.closeLocal()
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		_ = rt.Close(context.Background())
		return nil, session.ErrChatUnavailable
	}
	s.runtime[req.SessionID] = rt
	s.mu.Unlock()
	return rt, nil
}

// callCreate opens the bridge session, self-healing once when the bridge still
// holds a stale session for this ID (for example after a bounded close
// timeout): close the stale session and retry the create/resume.
func (s *Supervisor) callCreate(ctx context.Context, client *bridgewire.Client, params bridgewire.SessionCreateParams, resume bool, providerHandle string, result *bridgewire.SessionCreatedResult) error {
	call := func() error {
		if resume {
			return client.Call(ctx, "session.resume", bridgewire.SessionResumeParams{
				SessionCreateParams: params,
				ProviderHandle:      providerHandle,
			}, result)
		}
		return client.Call(ctx, "session.create", params, result)
	}
	err := call()
	if !isBridgeSessionExists(err) {
		return err
	}
	closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), chatRuntimeCloseTimeout)
	_ = client.Call(closeCtx, "session.close", bridgewire.SessionCloseParams{SessionID: params.SessionID}, nil)
	cancel()
	return call()
}

func isBridgeSessionExists(err error) bool {
	var rpc *bridgewire.RPCError
	return errors.As(err, &rpc) && rpc.Code == bridgeSessionExistsCode
}

func (s *Supervisor) Close(ctx context.Context) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	client := s.client
	s.client = nil
	runtimes := s.runtime
	s.runtime = make(map[string]*chatRuntime)
	s.mu.Unlock()
	for _, rt := range runtimes {
		_ = rt.closeLocal()
	}
	if client != nil {
		_ = client.Close()
	}
	return nil
}

func (s *Supervisor) adapterFor(harnessID string) (session.ChatAdapterInfo, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, info := range s.adapter {
		if info.Harness == harnessID {
			return info, true
		}
	}
	return session.ChatAdapterInfo{}, false
}

func (s *Supervisor) runtimeFor(sessionID string) *chatRuntime {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.runtime[sessionID]
}

func (s *Supervisor) remove(sessionID string) {
	s.mu.Lock()
	delete(s.runtime, sessionID)
	s.mu.Unlock()
}

func (s *Supervisor) handleEvent(event bridgewire.Event) {
	rt := s.runtimeFor(event.SessionID)
	if rt == nil {
		return
	}
	rt.handleEvent(event)
}

func (s *Supervisor) handleRequest(_ context.Context, method string, raw json.RawMessage) (any, error) {
	var base struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(raw, &base); err != nil || base.SessionID == "" {
		return nil, fmt.Errorf("invalid bridge request")
	}
	rt := s.runtimeFor(base.SessionID)
	if rt == nil {
		return nil, fmt.Errorf("session not found")
	}
	return rt.handleRequest(method, raw)
}

func (s *Supervisor) handleExit(err error) {
	s.mu.Lock()
	closing := s.closed
	s.client = nil
	s.adapter = nil
	runtimes := s.runtime
	s.runtime = make(map[string]*chatRuntime)
	if !closing {
		s.noteFailureLocked()
	}
	s.mu.Unlock()
	if closing {
		s.logger.Debug("bridge closed", "sessions", len(runtimes))
		return
	}
	s.logger.Warn("bridge exited", "error", err, "sessions", len(runtimes))
	for _, rt := range runtimes {
		rt.fail(err)
	}
}

var _ session.ChatRuntime = (*Supervisor)(nil)

func notSupported(method string) error {
	return fmt.Errorf("unsupported bridge request: %s", method)
}
