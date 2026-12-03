package host

import (
	"context"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const terminalChunkBytes = 32 << 10

func (a *Agent) attachTerminal(ctx context.Context, request protocol.TerminalAttachParams) (any, error) {
	if !protocol.ValidStreamID(request.StreamID) || request.SessionID == "" || request.ClientID == "" {
		return nil, protocol.InvalidParamsError("invalid terminal attach request")
	}
	if _, exists := a.terminal(request.StreamID); exists {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "stream already exists")
	}
	snapshot, err := a.backend.Get(ctx, request.SessionID)
	if err != nil {
		return nil, sessionRPCError(err)
	}
	terminal, err := a.backend.Attach(ctx, request.SessionID, request.ClientID)
	if err != nil {
		return nil, sessionRPCError(err)
	}
	conn := a.currentConn()
	if conn == nil {
		_ = terminal.Close()
		return nil, protocol.Errorf(protocol.ErrAPIOffline, "control connection is unavailable")
	}
	data := terminal.Snapshot()
	truncated := terminal.Truncated()
	if len(data) > protocol.MaxSnapshotBytes {
		data = data[len(data)-protocol.MaxSnapshotBytes:]
		for len(data) > 0 && !utf8.RuneStart(data[0]) {
			data = data[1:]
		}
		truncated = true
	}
	bridgeCtx, cancel := context.WithCancel(context.Background())
	a.addTerminal(request.StreamID, &terminalBridge{terminal: terminal, cancel: cancel})
	go a.runTerminal(bridgeCtx, conn, request.StreamID, terminal, data)
	cols, rows := terminal.Size()
	return protocol.TerminalAttachResult{
		StreamID: request.StreamID, SessionID: request.SessionID,
		IncarnationID: snapshot.IncarnationID, State: string(snapshot.State),
		Truncated: truncated, DroppedBytes: terminal.DroppedBytes(),
		Cols: cols, Rows: rows,
	}, nil
}

func (a *Agent) leaseTerminal(request protocol.TerminalLeaseParams) (any, error) {
	bridge, ok := a.terminal(request.StreamID)
	if !ok {
		return nil, protocol.Errorf(protocol.ErrStreamNotFound, "terminal stream not found")
	}
	switch request.Action {
	case "acquire":
		if err := bridge.terminal.AcquireInput(); err != nil {
			return nil, sessionRPCError(err)
		}
		return protocol.TerminalLeaseResult{Acquired: true}, nil
	case "takeover":
		if err := bridge.terminal.TakeoverInput(); err != nil {
			return nil, sessionRPCError(err)
		}
		return protocol.TerminalLeaseResult{Acquired: true}, nil
	case "release":
		bridge.terminal.ReleaseInput()
		return protocol.TerminalLeaseResult{Acquired: false}, nil
	default:
		return nil, protocol.InvalidParamsError("unknown lease action")
	}
}

func (a *Agent) runTerminal(ctx context.Context, conn *protocol.Conn, streamID string, terminal TerminalAttachment, snapshot []byte) {
	defer a.removeTerminal(streamID)
	defer terminal.Close()

	for offset := 0; offset < len(snapshot); offset += terminalChunkBytes {
		end := offset + terminalChunkBytes
		if end > len(snapshot) {
			end = len(snapshot)
		}
		if err := conn.SendStream(ctx, streamID, protocol.StreamTerminalSnapshot,
			protocol.TerminalSnapshotEvent{DataB64: protocol.EncodeBase64(snapshot[offset:end])}); err != nil {
			return
		}
	}
	if err := conn.SendStream(ctx, streamID, protocol.StreamTerminalSnapshotDone, nil); err != nil {
		return
	}

	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-terminal.Events():
			if !ok {
				return
			}
			if event.Lagged {
				if err := conn.SendStream(ctx, streamID, protocol.StreamTerminalLagged,
					protocol.TerminalLaggedEvent{DroppedBytes: event.DroppedBytes}); err != nil {
					return
				}
				continue
			}
			if len(event.Data) == 0 {
				continue
			}
			if err := conn.SendStream(ctx, streamID, protocol.StreamTerminalData,
				protocol.TerminalDataEvent{DataB64: protocol.EncodeBase64(event.Data)}); err != nil {
				return
			}
		case <-terminal.Done():
			code, requested, known := terminal.ExitStatus()
			exit := protocol.TerminalExitEvent{Requested: requested, OK: known}
			if known {
				exit.ExitCode = &code
			}
			sendCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = conn.SendStream(sendCtx, streamID, protocol.StreamTerminalExit, exit)
			cancel()
			return
		}
	}
}
