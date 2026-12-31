package sessiond

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

type terminalAttachmentState struct {
	clientID string
	channel  chan ptyx.Event
	minSeq   int64
	closed   bool
}

// TerminalProxy implements session.TerminalSession over a daemon slot.
type TerminalProxy struct {
	client        *Client
	sessionID     string
	incarnationID string
	runtimeID     string
	pid           int

	mu          sync.Mutex
	state       ptyx.State
	exitStatus  ptyx.ExitStatus
	exitOK      bool
	cols        uint16
	rows        uint16
	attachments map[string]*terminalAttachmentState
	done        chan struct{}
	doneClosed  bool
	unsubscribe func()
	lastSeq     int64
	closed      bool
}

// SpawnTerminal starts a terminal in this slot and returns its proxy.
func (c *Client) SpawnTerminal(ctx context.Context, params SpawnParams) (*TerminalProxy, error) {
	var spawned SpawnResult
	if err := c.Call(ctx, MethodSessionSpawn, params, &spawned); err != nil {
		return nil, mapClientError(err)
	}
	c.noteIncarnation(params.SessionID, params.IncarnationID)
	attach, err := c.AttachSession(ctx, params.SessionID, params.IncarnationID, 0)
	if err != nil {
		return nil, mapClientError(err)
	}
	return newTerminalProxy(c, params.SessionID, params.IncarnationID, spawned.RuntimeID, spawned.PID, attach)
}

// AttachTerminal attaches to an existing terminal session (host adoption).
func (c *Client) AttachTerminal(ctx context.Context, sessionID, incarnationID string, sinceSeq int64) (*TerminalProxy, AttachResult, error) {
	attach, err := c.AttachSession(ctx, sessionID, incarnationID, sinceSeq)
	if err != nil {
		return nil, AttachResult{}, mapClientError(err)
	}
	proxy, err := newTerminalProxy(c, sessionID, incarnationID, attach.RuntimeID, 0, attach)
	return proxy, attach, err
}

func newTerminalProxy(c *Client, sessionID, incarnationID, runtimeID string, pid int, attach AttachResult) (*TerminalProxy, error) {
	p := &TerminalProxy{
		client: c, sessionID: sessionID, incarnationID: incarnationID,
		runtimeID: runtimeID, pid: pid, state: ptyx.StateRunning,
		cols: attach.Cols, rows: attach.Rows,
		attachments: make(map[string]*terminalAttachmentState),
		done:        make(chan struct{}),
	}
	if attach.Closed {
		p.state = ptyx.StateExited
		p.exitOK = attach.ExitKnown
		if attach.ExitKnown {
			code := 0
			if attach.ExitCode != nil {
				code = *attach.ExitCode
			}
			p.exitStatus = ptyx.ExitStatus{Code: code, Requested: attach.ExitRequested}
		}
		p.doneClosed = true
		close(p.done)
		return p, nil
	}
	raw, unsubscribe, _ := c.SubscribeRaw(sessionID, incarnationID, attach.NextSeq, nil)
	p.unsubscribe = unsubscribe
	p.lastSeq = attach.NextSeq
	go p.pump(raw)
	return p, nil
}

func (p *TerminalProxy) pump(raw <-chan Event) {
	defer p.finish()
	for ev := range raw {
		// The event stream is keyed by session ID and can still carry events
		// from a replaced incarnation (for example its pty.exit while a new
		// incarnation spawns). A stale exit must not close this proxy.
		if ev.IncarnationID != "" && ev.IncarnationID != p.incarnationID {
			continue
		}
		p.mu.Lock()
		if ev.Seq > p.lastSeq {
			p.lastSeq = ev.Seq
		}
		switch ev.Type {
		case "pty.data":
			var payload struct {
				Data []byte `json:"data"`
			}
			if json.Unmarshal(ev.Data, &payload) == nil {
				for _, att := range p.attachments {
					if att.closed || ev.Seq <= att.minSeq {
						continue
					}
					att.channel <- ptyx.Event{Kind: ptyx.EventData, Data: append([]byte(nil), payload.Data...)}
				}
			}
		case "pty.lagged":
			var payload struct {
				DroppedBytes int64 `json:"droppedBytes"`
			}
			_ = json.Unmarshal(ev.Data, &payload)
			for _, att := range p.attachments {
				if att.closed || ev.Seq <= att.minSeq {
					continue
				}
				att.channel <- ptyx.Event{Kind: ptyx.EventLagged, DroppedBytes: payload.DroppedBytes}
			}
		case "pty.exit":
			var payload struct {
				Code      int    `json:"code"`
				Requested bool   `json:"requested"`
				OK        bool   `json:"ok"`
				Error     string `json:"error,omitempty"`
			}
			_ = json.Unmarshal(ev.Data, &payload)
			p.state = ptyx.StateExited
			p.exitOK = payload.OK
			status := ptyx.ExitStatus{Code: payload.Code, Requested: payload.Requested}
			if payload.Error != "" {
				status.Err = errors.New(payload.Error)
			}
			p.exitStatus = status
			if !p.doneClosed {
				p.doneClosed = true
				close(p.done)
			}
		}
		p.mu.Unlock()
	}
}

func (p *TerminalProxy) finish() {
	if p.unsubscribe != nil {
		p.unsubscribe()
	}
	p.mu.Lock()
	if !p.doneClosed {
		p.doneClosed = true
		close(p.done)
	}
	if p.state == ptyx.StateRunning {
		p.state = ptyx.StateExited
	}
	for _, att := range p.attachments {
		if !att.closed {
			att.closed = true
			close(att.channel)
		}
	}
	p.attachments = map[string]*terminalAttachmentState{}
	p.mu.Unlock()
}

func (p *TerminalProxy) ID() string        { return p.incarnationID }
func (p *TerminalProxy) PID() int          { return p.pid }
func (p *TerminalProxy) RuntimeID() string { return p.runtimeID }

func (p *TerminalProxy) State() ptyx.State {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.state
}

func (p *TerminalProxy) Done() <-chan struct{} { return p.done }

func (p *TerminalProxy) ExitStatus() (ptyx.ExitStatus, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.exitStatus, p.exitOK
}

func (p *TerminalProxy) Size() (uint16, uint16) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.cols, p.rows
}

func (p *TerminalProxy) Attach(clientID string) (*ptyx.Attachment, error) {
	if clientID == "" {
		return nil, ptyx.ErrInvalidConfig
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var result PTYAttachResult
	if err := p.client.Call(ctx, MethodPTYAttach, PTYAttachParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID,
		ClientID: clientID, Cols: p.cols, Rows: p.rows,
	}, &result); err != nil {
		var rpc *protocol.RPCError
		if errors.As(err, &rpc) && rpc.Data != nil && rpc.Data.Code == "session_not_found" {
			return nil, ptyx.ErrSessionNotFound
		}
		return nil, err
	}
	att := &terminalAttachmentState{
		clientID: clientID, channel: make(chan ptyx.Event, 1024),
		minSeq: result.NextSeq,
	}
	p.mu.Lock()
	if existing := p.attachments[clientID]; existing != nil && !existing.closed {
		existing.closed = true
		close(existing.channel)
	}
	p.attachments[clientID] = att
	if result.Cols > 0 {
		p.cols, p.rows = result.Cols, result.Rows
	}
	done := p.done
	p.mu.Unlock()
	detach := func() {
		p.mu.Lock()
		if cur := p.attachments[clientID]; cur == att && !cur.closed {
			cur.closed = true
			close(cur.channel)
			delete(p.attachments, clientID)
		}
		p.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = p.client.Call(ctx, MethodPTYLease, PTYLeaseParams{
			SessionID: p.sessionID, IncarnationID: p.incarnationID,
			ClientID: clientID, Action: "release",
		}, nil)
	}
	return &ptyx.Attachment{
		Snapshot: result.Snapshot, Truncated: result.Truncated,
		DroppedBytes: result.DroppedBytes, Cols: result.Cols, Rows: result.Rows,
		Events: att.channel, Done: done, Detach: detach,
	}, nil
}

func (p *TerminalProxy) lease(clientID, action string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var result PTYLeaseResult
	err := p.client.Call(ctx, MethodPTYLease, PTYLeaseParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, ClientID: clientID, Action: action,
	}, &result)
	if err != nil {
		var rpc *protocol.RPCError
		if errors.As(err, &rpc) && rpc.Data != nil && rpc.Data.Code == "input_lease_held" {
			return ptyx.ErrInputLeaseHeld
		}
		return err
	}
	return nil
}

func (p *TerminalProxy) AcquireInput(clientID string) error  { return p.lease(clientID, "acquire") }
func (p *TerminalProxy) TakeoverInput(clientID string) error { return p.lease(clientID, "takeover") }
func (p *TerminalProxy) ReleaseInput(clientID string)        { _ = p.lease(clientID, "release") }

func (p *TerminalProxy) Write(clientID string, data []byte) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := p.client.Call(ctx, MethodPTYInput, PTYInputParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, ClientID: clientID, Data: data,
	}, nil)
	if err != nil {
		return 0, err
	}
	return len(data), nil
}

func (p *TerminalProxy) Resize(cols, rows uint16) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := p.client.Call(ctx, MethodPTYResize, PTYResizeParams{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, ClientID: "host", Cols: cols, Rows: rows,
	}, nil)
	if err == nil {
		p.mu.Lock()
		p.cols, p.rows = cols, rows
		p.mu.Unlock()
	}
	return err
}

func (p *TerminalProxy) Terminate() error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return p.client.Call(ctx, MethodSessionStop, SessionRef{
		SessionID: p.sessionID, IncarnationID: p.incarnationID, Requested: true, Reason: "stop",
	}, nil)
}

func (p *TerminalProxy) Close() error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	p.mu.Unlock()
	if p.unsubscribe != nil {
		p.unsubscribe()
	}
	return nil
}

func (p *TerminalProxy) Remove(ctx context.Context) error {
	return p.client.Call(ctx, MethodSessionRemove, SessionRef{
		SessionID: p.sessionID, IncarnationID: p.incarnationID,
	}, nil)
}

// Compile-time assertion against the session package interface.
var _ session.TerminalSession = (*TerminalProxy)(nil)

// OwnerSlotInfo identifies the daemon slot owning this terminal session.
func (p *TerminalProxy) OwnerSlotInfo() (string, string, int, string) {
	hello := p.client.Hello()
	return hello.SlotID, hello.DaemonVersion, hello.Protocol, p.runtimeID
}
