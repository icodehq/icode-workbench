package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// wsAcceptOptions admits the desktop renderer's custom protocol origin.
// These sockets are authenticated by one-time tickets, not cookies, so the
// origin check is not the security boundary.
func wsAcceptOptions() *websocket.AcceptOptions {
	return &websocket.AcceptOptions{
		CompressionMode: websocket.CompressionDisabled,
		OriginPatterns:  []string{"icode://app"},
	}
}

type clientEventFrame struct {
	Type     string          `json:"type"`
	StreamID string          `json:"streamId,omitempty"`
	Event    string          `json:"event,omitempty"`
	Payload  json.RawMessage `json:"payload,omitempty"`
}

func (s *Server) handleEventsWS(w http.ResponseWriter, r *http.Request) {
	hostID := r.PathValue("hostId")
	if !s.tickets.Consume(r.URL.Query().Get("ticket"), "events", hostID, "", "") {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid or expired ticket")
		return
	}
	hc, ok := s.hosts.Connection(hostID)
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return
	}
	ws, err := websocket.Accept(w, r, wsAcceptOptions())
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

	callCtx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	err = hc.Call(callCtx, protocol.MethodHostSubscribe,
		protocol.HostSubscribeParams{StreamID: streamID}, nil)
	cancel()
	if err != nil {
		_, code, message := mapAPIError(err)
		_ = writeWSJSON(ws, map[string]any{"type": "error", "code": code, "message": message})
		return
	}
	if err := writeWSJSON(ws, map[string]any{"type": "ready", "streamId": streamID}); err != nil {
		return
	}

	readCtx := ws.CloseRead(r.Context())
	for {
		select {
		case <-readCtx.Done():
			return
		case <-stream.Done():
			_ = writeWSJSON(ws, map[string]any{"type": "closed"})
			return
		case event, ok := <-stream.Events:
			if !ok {
				return
			}
			frame := clientEventFrame{
				Type: "event", StreamID: event.StreamID, Event: event.Type, Payload: event.Payload,
			}
			if err := writeWSJSON(ws, frame); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleGroupEventsWS(w http.ResponseWriter, r *http.Request) {
	if !s.tickets.Consume(r.URL.Query().Get("ticket"), "group-events", "", "", "") {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid or expired ticket")
		return
	}
	ws, err := websocket.Accept(w, r, wsAcceptOptions())
	if err != nil {
		return
	}
	defer ws.CloseNow()
	frames, unsubscribe := s.groups.hub.subscribe(64)
	defer unsubscribe()
	if err := writeWSJSON(ws, map[string]any{"type": "ready"}); err != nil {
		return
	}
	readCtx := ws.CloseRead(r.Context())
	for {
		select {
		case <-readCtx.Done():
			return
		case frame, ok := <-frames:
			if !ok {
				return
			}
			writeCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			err := ws.Write(writeCtx, websocket.MessageText, frame)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

type terminalClientMessage struct {
	Type    string `json:"type"`
	Action  string `json:"action,omitempty"`
	DataB64 string `json:"dataB64,omitempty"`
	Cols    uint16 `json:"cols,omitempty"`
	Rows    uint16 `json:"rows,omitempty"`
}

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	hostID := r.PathValue("hostId")
	sessionID := r.PathValue("sessionId")
	if !s.tickets.Consume(r.URL.Query().Get("ticket"), "terminal", hostID, sessionID, "") {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid or expired ticket")
		return
	}
	hc, ok := s.hosts.Connection(hostID)
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return
	}
	cols := parseUint16(r.URL.Query().Get("cols"), 80)
	rows := parseUint16(r.URL.Query().Get("rows"), 24)

	ws, err := websocket.Accept(w, r, wsAcceptOptions())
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

	clientID := "ws_" + randomHex(8)
	callCtx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	var attached protocol.TerminalAttachResult
	err = hc.Call(callCtx, protocol.MethodTerminalAttach, protocol.TerminalAttachParams{
		StreamID: streamID, SessionID: sessionID, ClientID: clientID, Cols: cols, Rows: rows,
	}, &attached)
	cancel()
	if err != nil {
		_, code, message := mapAPIError(err)
		_ = writeWSJSON(ws, map[string]any{"type": "error", "code": code, "message": message})
		return
	}
	if err := writeWSJSON(ws, map[string]any{
		"type": "attached", "streamId": streamID, "sessionId": sessionID,
		"incarnationId": attached.IncarnationID, "state": attached.State,
		"truncated": attached.Truncated, "droppedBytes": attached.DroppedBytes,
		"cols": attached.Cols, "rows": attached.Rows,
	}); err != nil {
		return
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	out := make(chan []byte, 256)
	go terminalWriter(ws, out, ctx)
	go terminalEvents(stream, out, ctx, cancel)
	defer func() {
		detachCtx, detachCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer detachCancel()
		_ = hc.Notify(detachCtx, protocol.MethodTerminalDetach, protocol.TerminalDetachParams{StreamID: streamID})
	}()

	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		var message terminalClientMessage
		if err := json.Unmarshal(data, &message); err != nil {
			enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": protocol.ErrInvalidRequest, "message": "invalid message"})
			continue
		}
		switch message.Type {
		case "lease":
			action := message.Action
			if action == "" {
				action = "acquire"
			}
			leaseCtx, leaseCancel := context.WithTimeout(ctx, 10*time.Second)
			var result protocol.TerminalLeaseResult
			err := hc.Call(leaseCtx, protocol.MethodTerminalLease, protocol.TerminalLeaseParams{
				StreamID: streamID, Action: action,
			}, &result)
			leaseCancel()
			if err != nil {
				_, code, msg := mapAPIError(err)
				enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": code, "message": msg})
				continue
			}
			enqueueClientFrame(out, ctx, map[string]any{"type": "lease", "acquired": result.Acquired})
		case "input":
			if _, err := protocol.DecodeBase64(message.DataB64, protocol.MaxTerminalInputBytes); err != nil {
				enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": protocol.ErrInvalidRequest, "message": "invalid input"})
				continue
			}
			if err := hc.Notify(ctx, protocol.MethodTerminalInput, protocol.TerminalInputParams{
				StreamID: streamID, DataB64: message.DataB64,
			}); err != nil {
				return
			}
		case "resize":
			if message.Cols == 0 || message.Rows == 0 {
				enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": protocol.ErrInvalidRequest, "message": "invalid size"})
				continue
			}
			if err := hc.Notify(ctx, protocol.MethodTerminalResize, protocol.TerminalResizeParams{
				StreamID: streamID, Cols: message.Cols, Rows: message.Rows,
			}); err != nil {
				return
			}
		case "detach":
			return
		default:
			enqueueClientFrame(out, ctx, map[string]any{"type": "error", "code": protocol.ErrInvalidRequest, "message": "unknown message type"})
		}
	}
}

func terminalEvents(stream *Stream, out chan<- []byte, ctx context.Context, cancel context.CancelFunc) {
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
			frame := translateTerminalEvent(event)
			if frame == nil {
				continue
			}
			if !enqueueClientFrame(out, ctx, frame) {
				cancel()
				return
			}
		}
	}
}

func translateTerminalEvent(event protocol.StreamEvent) map[string]any {
	switch event.Type {
	case protocol.StreamTerminalSnapshot:
		var payload protocol.TerminalSnapshotEvent
		if json.Unmarshal(event.Payload, &payload) != nil {
			return nil
		}
		return map[string]any{"type": "snapshot", "dataB64": payload.DataB64}
	case protocol.StreamTerminalSnapshotDone:
		return map[string]any{"type": "snapshotDone"}
	case protocol.StreamTerminalData:
		var payload protocol.TerminalDataEvent
		if json.Unmarshal(event.Payload, &payload) != nil {
			return nil
		}
		return map[string]any{"type": "data", "dataB64": payload.DataB64}
	case protocol.StreamTerminalLagged:
		var payload protocol.TerminalLaggedEvent
		_ = json.Unmarshal(event.Payload, &payload)
		return map[string]any{"type": "lagged", "droppedBytes": payload.DroppedBytes}
	case protocol.StreamTerminalExit:
		var payload protocol.TerminalExitEvent
		_ = json.Unmarshal(event.Payload, &payload)
		return map[string]any{
			"type": "exit", "exitCode": payload.ExitCode,
			"requested": payload.Requested, "ok": payload.OK,
		}
	default:
		return map[string]any{"type": "event", "event": event.Type, "payload": event.Payload}
	}
}

func terminalWriter(ws *websocket.Conn, out <-chan []byte, ctx context.Context) {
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

func enqueueClientFrame(out chan<- []byte, ctx context.Context, frame any) bool {
	data, err := json.Marshal(frame)
	if err != nil {
		return false
	}
	select {
	case out <- data:
		return true
	case <-ctx.Done():
		return false
	default:
		return false
	}
}

func writeWSJSON(ws *websocket.Conn, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return ws.Write(ctx, websocket.MessageText, data)
}

func parseUint16(value string, fallback uint16) uint16 {
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseUint(value, 10, 16)
	if err != nil || parsed == 0 {
		return fallback
	}
	return uint16(parsed)
}
