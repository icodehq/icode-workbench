package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const repoOperationStatusTimeout = 15 * time.Second

type repoOperationClientFrame struct {
	Type          string                      `json:"type"`
	Operation     string                      `json:"operation,omitempty"`
	Path          string                      `json:"path,omitempty"`
	RepoID        string                      `json:"repoId,omitempty"`
	URL           string                      `json:"url,omitempty"`
	Parent        string                      `json:"parent,omitempty"`
	Name          string                      `json:"name,omitempty"`
	DefaultBranch string                      `json:"defaultBranch,omitempty"`
	Identity      *protocol.RepoIdentityInput `json:"identity,omitempty"`
	Auth          *protocol.RepoCloneAuth     `json:"auth,omitempty"`
}

func (s *Server) handleRepoOperationsWS(w http.ResponseWriter, r *http.Request) {
	hostID := r.PathValue("hostId")
	if !s.tickets.Consume(r.URL.Query().Get("ticket"), "repo", hostID, "", "") {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid or expired ticket")
		return
	}
	hc, ok := s.hosts.Connection(hostID)
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return
	}
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer ws.CloseNow()

	streamID := protocol.NewStreamID()
	stream, err := hc.RegisterStream(streamID, 256)
	if err != nil {
		_ = writeWSJSON(ws, map[string]any{"type": "error", "code": protocol.ErrHostOffline, "message": "host is offline"})
		return
	}
	defer hc.UnregisterStream(streamID)
	if err := writeWSJSON(ws, map[string]any{"type": "ready", "streamId": streamID}); err != nil {
		return
	}

	messages := make(chan repoOperationClientFrame, 4)
	readCtx, cancelRead := context.WithCancel(r.Context())
	defer cancelRead()
	go func() {
		defer close(messages)
		for {
			_, data, readErr := ws.Read(readCtx)
			if readErr != nil {
				return
			}
			var frame repoOperationClientFrame
			if json.Unmarshal(data, &frame) != nil {
				continue
			}
			select {
			case messages <- frame:
			case <-readCtx.Done():
				return
			}
		}
	}()

	var active bool
	var operation string
	stop := func() {
		if !active {
			return
		}
		active = false
		_ = hc.Notify(context.Background(), protocol.MethodStreamCancel,
			protocol.StreamCancelParams{StreamID: streamID})
	}
	defer stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-stream.Done():
			if active {
				s.pollRepoOperation(r.Context(), ws, hc, streamID)
			}
			return
		case event, ok := <-stream.Events:
			if !ok {
				if active {
					s.pollRepoOperation(r.Context(), ws, hc, streamID)
				}
				return
			}
			if !active {
				continue
			}
			switch event.Type {
			case protocol.StreamRepoProgress:
				var progress protocol.RepoProgress
				if json.Unmarshal(event.Payload, &progress) != nil {
					continue
				}
				if err := writeWSJSON(ws, map[string]any{
					"type": "progress", "operation": operation,
					"phase": progress.Phase, "detail": progress.Detail,
				}); err != nil {
					return
				}
			case protocol.StreamRepoDone, protocol.StreamRepoFailed:
				var status protocol.RepoOperationStatus
				if json.Unmarshal(event.Payload, &status) != nil {
					continue
				}
				active = false
				_ = writeWSJSON(ws, repoOperationTerminalFrame(status))
				return
			}
		case frame, ok := <-messages:
			if !ok {
				return
			}
			switch frame.Type {
			case "start":
				if active {
					_ = writeWSJSON(ws, repoOperationErrorFrame(protocol.ErrInvalidRequest, "an operation is already running"))
					return
				}
				accepted, startErr := s.startRepoOperation(r.Context(), hc, streamID, frame)
				if startErr != nil {
					status, code, message := mapAPIError(startErr)
					_ = status
					_ = writeWSJSON(ws, repoOperationErrorFrame(code, message))
					return
				}
				active = true
				operation = frame.Operation
				if err := writeWSJSON(ws, map[string]any{
					"type": "started", "streamId": streamID,
					"operation": operation, "repository": accepted.Repository,
				}); err != nil {
					return
				}
			case "cancel":
				if active {
					_ = hc.Notify(context.Background(), protocol.MethodStreamCancel,
						protocol.StreamCancelParams{StreamID: streamID})
				}
			}
		}
	}
}

func (s *Server) startRepoOperation(
	ctx context.Context,
	hc *HostConn,
	streamID string,
	frame repoOperationClientFrame,
) (protocol.RepoOperationAccepted, error) {
	var accepted protocol.RepoOperationAccepted
	switch frame.Operation {
	case "init":
		if frame.Path == "" {
			return accepted, protocol.Errorf(protocol.ErrInvalidRequest, "path is required")
		}
		params := protocol.RepoInitParams{
			StreamID: streamID, Path: frame.Path, Name: frame.Name,
			DefaultBranch: frame.DefaultBranch, Identity: frame.Identity,
		}
		err := s.callHost(ctx, hc, protocol.MethodRepoInit, params, &accepted, 60*time.Second)
		return accepted, err
	case "clone":
		if frame.URL == "" || frame.Parent == "" || frame.Name == "" {
			return accepted, protocol.Errorf(protocol.ErrInvalidRequest, "url, parent, and name are required")
		}
		params := protocol.RepoCloneParams{
			StreamID: streamID, URL: frame.URL, Parent: frame.Parent,
			Name: frame.Name, Auth: frame.Auth,
		}
		err := s.callHost(ctx, hc, protocol.MethodRepoClone, params, &accepted, 30*time.Second)
		return accepted, err
	case "retry":
		if frame.RepoID == "" {
			return accepted, protocol.Errorf(protocol.ErrInvalidRequest, "repository ID is required")
		}
		params := protocol.RepoRetryParams{
			StreamID: streamID, RepoID: frame.RepoID, Identity: frame.Identity,
		}
		err := s.callHost(ctx, hc, protocol.MethodRepoPreparationRetry, params, &accepted, 60*time.Second)
		return accepted, err
	default:
		return accepted, protocol.Errorf(protocol.ErrInvalidRequest, "unknown repository operation")
	}
}

func (s *Server) pollRepoOperation(ctx context.Context, ws *websocket.Conn, hc *HostConn, streamID string) {
	deadline := time.Now().Add(16 * time.Minute)
	for time.Now().Before(deadline) {
		var status protocol.RepoOperationStatus
		ctx, cancel := context.WithTimeout(context.Background(), repoOperationStatusTimeout)
		err := s.callHost(ctx, hc, protocol.MethodRepoOperationStatus,
			protocol.RepoOperationStatusParams{StreamID: streamID}, &status, repoOperationStatusTimeout)
		cancel()
		if err != nil {
			_, code, message := mapAPIError(err)
			_ = writeWSJSON(ws, repoOperationErrorFrame(code, message))
			return
		}
		if status.State != "running" {
			_ = writeWSJSON(ws, repoOperationTerminalFrame(status))
			return
		}
		timer := time.NewTimer(2 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
	_ = writeWSJSON(ws, repoOperationErrorFrame(protocol.ErrHostTimeout, "operation status timed out"))
}

func repoOperationTerminalFrame(status protocol.RepoOperationStatus) map[string]any {
	frameType := "failed"
	if status.State == "done" {
		frameType = "done"
	}
	return map[string]any{
		"type": frameType, "streamId": status.StreamID,
		"operation": status.Operation, "repository": status.Repository,
		"path": status.Path, "destination": status.Destination,
		"unborn": status.Unborn, "initialized": status.Initialized,
		"committedFiles": status.CommittedFiles, "createdGitignore": status.CreatedGitignore,
		"credential": status.Credential, "error": status.Error,
		"cleanup": status.Cleanup, "progress": status.Progress,
	}
}

func repoOperationErrorFrame(code, message string) map[string]any {
	return map[string]any{"type": "error", "code": code, "message": message}
}
