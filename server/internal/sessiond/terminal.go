package sessiond

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

type terminalChunk struct {
	seq  int64
	data []byte
}

type terminalSession struct {
	d             *Daemon
	sessionID     string
	incarnationID string
	runtimeID     string
	harness       string
	title         string
	cleanupPaths  []string
	pty           *ptyx.Session
	prepared      *activity.Prepared
	attachment    *ptyx.Attachment
	startedAt     time.Time

	mu            sync.Mutex
	seq           int64
	chunks        []terminalChunk
	bytes         int
	maxBytes      int
	truncated     bool
	droppedBytes  int64
	exitStatus    ptyx.ExitStatus
	exitOK        bool
	closed        bool
	stopRequested bool
}

func (d *Daemon) spawnTerminal(params SpawnParams) (*terminalSession, error) {
	spec := params.Terminal
	argv := append([]string(nil), spec.Argv...)
	env := append([]string(nil), spec.Env...)
	var observer ptyx.OutputObserver
	var prepared *activity.Prepared
	if spec.PrepareActivity && d.activity != nil {
		p, err := d.activity.Prepare(activity.Spec{
			SessionID: params.SessionID, IncarnationID: params.IncarnationID,
			Harness: spec.Harness, Version: spec.HarnessVersion,
			Capabilities: spec.Capabilities, Env: env,
		})
		if err != nil {
			d.logger.Warn("sessiond activity prepare failed", "session", params.SessionID, "error", err)
		} else {
			prepared = &p
			argv = append(argv, p.Args...)
			env = p.Env
			observer = p.Observer
		}
	}
	cols, rows := spec.Cols, spec.Rows
	if cols == 0 {
		cols = 100
	}
	if rows == 0 {
		rows = 30
	}
	ptySession, err := d.pty.Create(ptyx.Spec{
		ID: params.IncarnationID, Argv: argv, Dir: spec.Dir, Env: env,
		Cols: cols, Rows: rows, ScrollbackBytes: spec.ScrollbackBytes, Observer: observer,
	})
	if err != nil {
		if prepared != nil && prepared.Close != nil {
			_ = prepared.Close()
		}
		return nil, protocol.Errorf("launch_failed", err.Error())
	}
	maxBytes := 2 << 20
	if spec.ScrollbackBytes > 0 {
		maxBytes = spec.ScrollbackBytes
	}
	t := &terminalSession{
		d: d, sessionID: params.SessionID, incarnationID: params.IncarnationID,
		runtimeID: "rt_" + randomHex(8), harness: spec.Harness,
		cleanupPaths: append([]string(nil), params.CleanupPaths...),
		pty:          ptySession, prepared: prepared, maxBytes: maxBytes, startedAt: runtime.NowUTC(),
	}
	att, err := ptySession.Attach("sessiond-internal")
	if err != nil {
		_ = ptySession.Close()
		if prepared != nil && prepared.Close != nil {
			_ = prepared.Close()
		}
		return nil, protocol.Errorf("launch_failed", err.Error())
	}
	t.attachment = att
	if len(att.Snapshot) > 0 {
		t.appendChunk(att.Snapshot)
	}
	d.sessionsMu.Lock()
	d.terminals[params.SessionID] = t
	d.sessionsMu.Unlock()
	go t.readLoop()
	go t.waitExit()
	return t, nil
}

func (t *terminalSession) readLoop() {
	for event := range t.attachment.Events {
		if event.Kind == ptyx.EventLagged {
			seq := t.nextSeq()
			t.d.addDropped(event.DroppedBytes)
			t.d.broadcast(NotifyEvent, Event{
				SessionID: t.sessionID, IncarnationID: t.incarnationID, Seq: seq,
				Type: "pty.lagged", Data: mustJSON(map[string]any{"droppedBytes": event.DroppedBytes}),
			})
			continue
		}
		if len(event.Data) == 0 {
			continue
		}
		seq := t.appendChunk(event.Data)
		data := append([]byte(nil), event.Data...)
		t.d.broadcast(NotifyEvent, Event{
			SessionID: t.sessionID, IncarnationID: t.incarnationID, Seq: seq,
			Type: "pty.data", Data: mustJSON(map[string]any{"data": data}),
		})
	}
}

func (t *terminalSession) waitExit() {
	<-t.attachment.Done
	status, ok := t.pty.ExitStatus()
	seq := t.nextSeq()
	t.mu.Lock()
	t.exitStatus = status
	t.exitOK = ok
	t.closed = true
	t.mu.Unlock()
	data := map[string]any{"code": status.Code, "requested": status.Requested || t.stopRequested, "ok": ok}
	if status.Err != nil {
		data["error"] = status.Err.Error()
	}
	t.d.broadcast(NotifyEvent, Event{
		SessionID: t.sessionID, IncarnationID: t.incarnationID, Seq: seq,
		Type: "pty.exit", Data: mustJSON(data),
	})
	t.attachment.Detach()
	if t.prepared != nil && t.prepared.Close != nil {
		_ = t.prepared.Close()
		t.prepared = nil
	}
	t.d.cleanupPaths(t.cleanupPaths)
	t.d.sessionsMu.Lock()
	// Keep the session until explicit remove if still referenced by host
	// attach; exited terminals are no longer attachable, so remove immediately.
	delete(t.d.terminals, t.sessionID)
	t.d.sessionsMu.Unlock()
	_ = t.d.writeRegistry()
	t.d.scheduleIdle()
}

func (t *terminalSession) nextSeq() int64 {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.seq++
	return t.seq
}

func (t *terminalSession) appendChunk(data []byte) int64 {
	chunk := append([]byte(nil), data...)
	t.mu.Lock()
	defer t.mu.Unlock()
	t.seq++
	seq := t.seq
	t.chunks = append(t.chunks, terminalChunk{seq: seq, data: chunk})
	t.bytes += len(chunk)
	for t.bytes > t.maxBytes && len(t.chunks) > 1 {
		drop := t.chunks[0]
		t.chunks = t.chunks[1:]
		t.bytes -= len(drop.data)
		t.droppedBytes += int64(len(drop.data))
		t.truncated = true
	}
	return seq
}

func (d *Daemon) addDropped(_ int64) {}

func (t *terminalSession) info() SessionInfo {
	t.mu.Lock()
	defer t.mu.Unlock()
	return SessionInfo{
		SessionID: t.sessionID, IncarnationID: t.incarnationID, Kind: "terminal",
		RuntimeID: t.runtimeID, PID: t.pty.PID(), State: t.stateLocked(),
		Harness: t.harness, Title: t.title, StartedAt: t.startedAt.Format(time.RFC3339),
		LastSeq: t.seq, Closed: t.closed,
	}
}

func (t *terminalSession) stateLocked() string {
	if t.closed {
		return "exited"
	}
	if t.pty.State() == ptyx.StateRunning {
		return "live"
	}
	return "exited"
}

func (t *terminalSession) snapshotLocked() ([]byte, bool, int64) {
	var out []byte
	for _, chunk := range t.chunks {
		out = append(out, chunk.data...)
	}
	return out, t.truncated, t.droppedBytes
}

func (t *terminalSession) attach(sinceSeq int64) AttachResult {
	t.mu.Lock()
	snapshot, truncated, dropped := t.snapshotLocked()
	result := AttachResult{
		SessionID: t.sessionID, IncarnationID: t.incarnationID, Kind: "terminal",
		RuntimeID: t.runtimeID, NextSeq: t.seq, Snapshot: snapshot,
		Truncated: truncated, DroppedBytes: dropped, Closed: t.closed,
		Cols: t.colsLocked(), Rows: t.rowsLocked(),
		Activity: t.d.activitySummary(t.sessionID),
	}
	t.mu.Unlock()
	return result
}

func (t *terminalSession) colsLocked() uint16 {
	cols, _ := t.pty.Size()
	return cols
}

func (t *terminalSession) rowsLocked() uint16 {
	_, rows := t.pty.Size()
	return rows
}

func (t *terminalSession) stop(requested bool) error {
	t.mu.Lock()
	t.stopRequested = requested
	t.mu.Unlock()
	return t.pty.Terminate()
}

func (t *terminalSession) remove() error {
	if t.prepared != nil && t.prepared.Close != nil {
		_ = t.prepared.Close()
		t.prepared = nil
	}
	_ = t.pty.Close()
	d := t.d
	d.cleanupPaths(t.cleanupPaths)
	return nil
}

func (d *Daemon) ptyAttach(raw json.RawMessage) (any, error) {
	var params PTYAttachParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid pty.attach params")
	}
	t, err := d.getTerminal(params.SessionID, params.IncarnationID)
	if err != nil {
		return nil, err
	}
	t.mu.Lock()
	snapshot, truncated, dropped := t.snapshotLocked()
	result := PTYAttachResult{
		Snapshot: snapshot, Truncated: truncated, DroppedBytes: dropped,
		Cols: t.colsLocked(), Rows: t.rowsLocked(), NextSeq: t.seq,
	}
	t.mu.Unlock()
	return result, nil
}

func (d *Daemon) ptyInput(raw json.RawMessage) error {
	var params PTYInputParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid pty.input params")
	}
	t, err := d.getTerminal(params.SessionID, params.IncarnationID)
	if err != nil {
		return err
	}
	if _, err := t.pty.Write(params.ClientID, params.Data); err != nil {
		return protocol.Errorf("terminal_unavailable", err.Error())
	}
	return nil
}

func (d *Daemon) ptyResize(raw json.RawMessage) error {
	var params PTYResizeParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return protocol.InvalidParamsError("invalid pty.resize params")
	}
	t, err := d.getTerminal(params.SessionID, params.IncarnationID)
	if err != nil {
		return err
	}
	if err := t.pty.Resize(params.Cols, params.Rows); err != nil {
		return protocol.Errorf("terminal_unavailable", err.Error())
	}
	return nil
}

func (d *Daemon) ptyLease(raw json.RawMessage, c *conn) (any, error) {
	var params PTYLeaseParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, protocol.InvalidParamsError("invalid pty.lease params")
	}
	t, err := d.getTerminal(params.SessionID, params.IncarnationID)
	if err != nil {
		return nil, err
	}
	switch params.Action {
	case "acquire":
		if err := t.pty.AcquireInput(params.ClientID); err != nil {
			return nil, protocol.Errorf("input_lease_held", err.Error())
		}
		d.setLeaseOwner(params.SessionID, params.IncarnationID, c, params.ClientID)
		return PTYLeaseResult{Acquired: true}, nil
	case "takeover":
		if err := t.pty.TakeoverInput(params.ClientID); err != nil {
			return nil, protocol.Errorf("terminal_unavailable", err.Error())
		}
		d.setLeaseOwner(params.SessionID, params.IncarnationID, c, params.ClientID)
		return PTYLeaseResult{Acquired: true}, nil
	case "release":
		d.clearLeaseOwner(params.SessionID, params.IncarnationID, c)
		t.pty.ReleaseInput(params.ClientID)
		return PTYLeaseResult{Acquired: false}, nil
	default:
		return nil, protocol.InvalidParamsError("unknown lease action")
	}
}

func (d *Daemon) cleanupPaths(paths []string) {
	if len(paths) == 0 {
		return
	}
	root := filepath.Join(d.opts.HostDataDir, "providers", "ephemeral")
	for _, path := range paths {
		clean := filepath.Clean(path)
		if clean == root || !strings.HasPrefix(clean, root+string(filepath.Separator)) {
			continue
		}
		_ = os.RemoveAll(clean)
	}
}

var (
	_ = errors.New
	_ = fmt.Sprintf
)
