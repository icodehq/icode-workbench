package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type fileWatchClientMessage struct {
	Type  string   `json:"type"`
	Roots []string `json:"roots,omitempty"`
}

// handleFilesWatchWS bridges one browser worktree watch to the host's fsx
// subscription. The client sends watched roots after ready; any change batch
// is relayed as a file.changed event. A dropped stream closes the socket so
// the client reconnects and reconciles.
func (s *Server) handleFilesWatchWS(w http.ResponseWriter, r *http.Request) {
	hostID := r.PathValue("hostId")
	worktreeID := r.PathValue("worktreeId")
	if !s.tickets.Consume(r.URL.Query().Get("ticket"), "files", hostID, "", worktreeID) {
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

	callCtx, cancelCall := context.WithTimeout(r.Context(), 10*time.Second)
	var started protocol.FileWatchResult
	err = hc.Call(callCtx, protocol.MethodFileWatch, protocol.FileWatchParams{
		StreamID: streamID, WorktreeID: worktreeID,
	}, &started)
	cancelCall()
	if err != nil {
		_, code, message := mapAPIError(err)
		_ = writeWSJSON(ws, map[string]any{"type": "error", "code": code, "message": message})
		return
	}
	if err := writeWSJSON(ws, map[string]any{
		"type": "ready", "streamId": streamID, "worktreeId": worktreeID, "mode": started.Mode,
	}); err != nil {
		return
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	out := make(chan []byte, 256)
	go fileWatchWriter(ws, out, ctx)
	go fileWatchEvents(stream, out, ctx, cancel)
	defer func() {
		detachCtx, detachCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer detachCancel()
		_ = hc.Notify(detachCtx, protocol.MethodStreamCancel, protocol.StreamCancelParams{StreamID: streamID})
	}()

	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		var message fileWatchClientMessage
		if err := json.Unmarshal(data, &message); err != nil {
			enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": protocol.ErrInvalidRequest, "message": "invalid message"})
			continue
		}
		switch message.Type {
		case "roots":
			rootsCtx, rootsCancel := context.WithTimeout(ctx, 10*time.Second)
			var result protocol.FileWatchRootsResult
			err := hc.Call(rootsCtx, protocol.MethodFileWatchRoots, protocol.FileWatchRootsParams{
				StreamID: streamID, Roots: message.Roots,
			}, &result)
			rootsCancel()
			if err != nil {
				_, code, msg := mapAPIError(err)
				enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": code, "message": msg})
				continue
			}
			enqueueClientFrame(out, ctx, map[string]any{
				"type": "roots", "bound": result.Bound,
				"missing": result.Missing, "dropped": result.Dropped,
			})
		case "stop":
			return
		default:
			enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": protocol.ErrInvalidRequest, "message": "unknown message type"})
		}
	}
}

func fileWatchEvents(stream *Stream, out chan<- []byte, ctx context.Context, cancel context.CancelFunc) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-stream.Done():
			cancel()
			return
		case event, ok := <-stream.Events:
			if !ok {
				cancel()
				return
			}
			if event.Type != protocol.StreamFileChanged {
				continue
			}
			var payload protocol.FileWatchChanged
			if json.Unmarshal(event.Payload, &payload) != nil {
				continue
			}
			frame := map[string]any{
				"type": "event", "event": protocol.StreamFileChanged, "payload": payload,
			}
			data, err := json.Marshal(frame)
			if err != nil {
				continue
			}
			select {
			case out <- data:
			case <-ctx.Done():
				return
			default:
				// A slow consumer loses changes; close so it reconnects and rescans.
				cancel()
				return
			}
		}
	}
}

func fileWatchWriter(ws *websocket.Conn, out <-chan []byte, ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case data := <-out:
			writeCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			err := ws.Write(writeCtx, websocket.MessageText, data)
			cancel()
			if err != nil {
				return
			}
		}
	}
}
