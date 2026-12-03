package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

const maxSessionList = 1000

func (a *Agent) handleRequest(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case protocol.MethodSessionList:
		sessions, err := a.backend.List(ctx)
		if err != nil {
			return nil, sessionRPCError(err)
		}
		truncated := false
		if len(sessions) > maxSessionList {
			sessions = sessions[:maxSessionList]
			truncated = true
		}
		out := make([]protocol.SessionSnapshot, 0, len(sessions))
		for _, snapshot := range sessions {
			out = append(out, toWireSnapshot(snapshot))
		}
		return protocol.SessionListResult{Sessions: out, Truncated: truncated}, nil
	case protocol.MethodSessionGet:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		snapshot, err := a.backend.Get(ctx, request.SessionID)
		if err != nil {
			return nil, sessionRPCError(err)
		}
		return toWireSnapshot(snapshot), nil
	case protocol.MethodSessionCreate:
		var request protocol.SessionCreateParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid create request")
		}
		result, err := a.backend.Create(ctx, session.CreateRequest{
			RepositoryID: request.RepositoryID, RepositoryPath: request.RepositoryPath,
			Harness: request.Harness, ProviderID: request.ProviderID,
			StartFrom: request.StartFrom, Cols: request.Cols, Rows: request.Rows,
		})
		if err != nil {
			return nil, sessionRPCError(err)
		}
		return toWireLaunch(result), nil
	case protocol.MethodSessionStop:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		snapshot, err := a.backend.Stop(ctx, request.SessionID)
		if err != nil {
			return nil, sessionRPCError(err)
		}
		return toWireSnapshot(snapshot), nil
	case protocol.MethodSessionResume:
		return a.relaunch(ctx, params, true)
	case protocol.MethodSessionRestart:
		return a.relaunch(ctx, params, false)
	case protocol.MethodSessionRemove:
		var request protocol.SessionRemoveParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid remove request")
		}
		result, err := a.backend.Remove(ctx, request.SessionID, session.RemoveOptions{DeleteBranch: request.DeleteBranch})
		if err != nil {
			return nil, sessionRPCError(err)
		}
		return toWireRemove(result), nil
	case protocol.MethodSessionSubscribe:
		var request protocol.SessionSubscribeParams
		if err := protocol.Decode(params, &request); err != nil || !protocol.ValidStreamID(request.StreamID) {
			return nil, protocol.InvalidParamsError("invalid stream ID")
		}
		if err := a.startSubscription(request.StreamID); err != nil {
			return nil, err
		}
		return protocol.SessionSubscribeResult{Subscribed: true}, nil
	case protocol.MethodTerminalAttach:
		var request protocol.TerminalAttachParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid terminal attach request")
		}
		return a.attachTerminal(ctx, request)
	case protocol.MethodTerminalLease:
		var request protocol.TerminalLeaseParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid terminal lease request")
		}
		return a.leaseTerminal(request)
	case protocol.MethodProviderProbe:
		var request protocol.ProviderProbeParams
		if err := protocol.Decode(params, &request); err != nil || request.ProviderID == "" {
			return nil, protocol.InvalidParamsError("invalid provider ID")
		}
		cfg, err := a.resolver.Resolve(ctx, request.ProviderID)
		if err != nil {
			return nil, err
		}
		probe, err := provider.Probe(ctx, cfg)
		if err != nil {
			return nil, protocol.Errorf(protocol.ErrProviderResolve, "provider probe failed")
		}
		return protocol.ProviderProbeResult{Probe: protocol.ProbeResult{
			OK: probe.OK, Code: string(probe.Code), Status: probe.Status,
			LatencyMS: probe.Latency.Milliseconds(), Message: probe.Message,
		}}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func (a *Agent) relaunch(ctx context.Context, params json.RawMessage, resume bool) (any, error) {
	var request protocol.SessionIDParams
	if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
		return nil, protocol.InvalidParamsError("invalid session ID")
	}
	var result session.LaunchResult
	var err error
	if resume {
		result, err = a.backend.Resume(ctx, request.SessionID)
	} else {
		result, err = a.backend.Restart(ctx, request.SessionID)
	}
	if err != nil {
		return nil, sessionRPCError(err)
	}
	return toWireLaunch(result), nil
}

func (a *Agent) handleNotification(_ context.Context, method string, params json.RawMessage) {
	switch method {
	case protocol.MethodTerminalInput:
		var request protocol.TerminalInputParams
		if err := protocol.Decode(params, &request); err != nil {
			return
		}
		bridge, ok := a.terminal(request.StreamID)
		if !ok {
			return
		}
		data, err := protocol.DecodeBase64(request.DataB64, protocol.MaxTerminalInputBytes)
		if err != nil {
			return
		}
		_, _ = bridge.terminal.Write(data)
	case protocol.MethodTerminalResize:
		var request protocol.TerminalResizeParams
		if err := protocol.Decode(params, &request); err != nil {
			return
		}
		bridge, ok := a.terminal(request.StreamID)
		if !ok {
			return
		}
		_ = bridge.terminal.Resize(request.Cols, request.Rows)
	case protocol.MethodTerminalDetach, protocol.MethodStreamCancel:
		var request protocol.StreamCancelParams
		if err := protocol.Decode(params, &request); err != nil {
			return
		}
		a.cancelStream(request.StreamID)
	}
}

func sessionRPCError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, session.ErrSessionNotFound):
		return protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
	case errors.Is(err, session.ErrLiveSession):
		return protocol.Errorf(protocol.ErrSessionLive, "session is live")
	case errors.Is(err, session.ErrSessionStarting):
		return protocol.Errorf(protocol.ErrSessionStarting, "session is starting")
	case errors.Is(err, session.ErrSessionNotLive):
		return protocol.Errorf(protocol.ErrSessionNotLive, "session is not live")
	case errors.Is(err, session.ErrTerminalUnavailable):
		return protocol.Errorf(protocol.ErrTerminalUnavailable, "terminal is unavailable")
	case errors.Is(err, session.ErrStaleIncarnation):
		return protocol.Errorf(protocol.ErrStaleIncarnation, "stale incarnation")
	case errors.Is(err, session.ErrStopIncomplete):
		return protocol.Errorf(protocol.ErrTerminalUnavailable, "process is still running")
	case errors.Is(err, ptyx.ErrInputLeaseHeld):
		return protocol.Errorf(protocol.ErrInputLeaseHeld, "input lease is held by another client")
	case errors.Is(err, session.ErrInvalidRequest):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())
	case errors.Is(err, session.ErrNoResumeToken), errors.Is(err, session.ErrNotResumable),
		errors.Is(err, session.ErrResumeDataMissing):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())
	case errors.Is(err, session.ErrProviderUnavailable):
		return protocol.Errorf(protocol.ErrProviderResolve, "provider is unavailable")
	case errors.Is(err, context.DeadlineExceeded):
		return protocol.RetryableErrorf(protocol.ErrHostTimeout, "host operation timed out")
	case errors.Is(err, context.Canceled):
		return protocol.Errorf(protocol.ErrStreamCanceled, "operation canceled")
	}
	var launch *session.LaunchError
	if errors.As(err, &launch) {
		return protocol.Errorf(protocol.ErrLaunchFailed,
			fmt.Sprintf("session launch failed at %s", launch.Stage))
	}
	return protocol.Errorf(protocol.ErrInternal, "session operation failed")
}
