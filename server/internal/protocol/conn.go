package protocol

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// Handler handles one incoming request. It may call Call on the same
// connection; the read loop dispatches responses concurrently.
type Handler func(ctx context.Context, method string, params json.RawMessage) (any, error)

// NotificationHandler handles one incoming notification.
type NotificationHandler func(ctx context.Context, method string, params json.RawMessage)

// StreamHandler handles one incoming stream.event notification.
type StreamHandler func(ctx context.Context, event StreamEvent)

// Options configures a connection.
type Options struct {
	Handler       Handler
	Notifications NotificationHandler
	Streams       StreamHandler

	MaxFrameBytes int64
	MaxHandlers   int
	SendFrames    int
	SendBytes     int64
	BusyCode      string
	ClosedCode    string
	Logger        *slog.Logger
	HTTPClient    *http.Client
	// OnReady runs after the connection is constructed but before the read
	// loop starts. It is useful for publishing the connection to its owner.
	OnReady func(*Conn)
}

// Conn is one multiplexed host connection. It is safe for concurrent use.
type Conn struct {
	ws     *websocket.Conn
	opts   Options
	prefix string
	seq    atomic.Uint64

	queue *sendQueue
	done  chan struct{}
	sem   chan struct{}

	closeOnce sync.Once
	mu        sync.Mutex
	closeErr  *RPCError

	pendingMu sync.Mutex
	pending   map[string]chan *Response
	closed    bool
}

func applyDefaults(opts Options) Options {
	if opts.MaxFrameBytes <= 0 {
		opts.MaxFrameBytes = MaxFrameBytes
	}
	if opts.MaxHandlers <= 0 {
		opts.MaxHandlers = 64
	}
	if opts.SendFrames <= 0 {
		opts.SendFrames = 256
	}
	if opts.SendBytes <= 0 {
		opts.SendBytes = MaxFrameBytes
	}
	if opts.BusyCode == "" {
		opts.BusyCode = ErrHostBusy
	}
	if opts.ClosedCode == "" {
		opts.ClosedCode = ErrProtocol
	}
	return opts
}

func newConn(ws *websocket.Conn, opts Options, prefix string) *Conn {
	opts = applyDefaults(opts)
	ws.SetReadLimit(opts.MaxFrameBytes)
	c := &Conn{
		ws:      ws,
		opts:    opts,
		prefix:  prefix,
		queue:   newSendQueue(opts.SendFrames, opts.SendBytes),
		done:    make(chan struct{}),
		sem:     make(chan struct{}, opts.MaxHandlers),
		pending: make(map[string]chan *Response),
	}
	if opts.OnReady != nil {
		opts.OnReady(c)
	}
	go c.readLoop()
	go c.writeLoop()
	return c
}

// Dial opens an outbound host connection.
func Dial(ctx context.Context, url string, header http.Header, opts Options) (*Conn, error) {
	ws, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{
		HTTPHeader:   header,
		Subprotocols: []string{Subprotocol},
		HTTPClient:   opts.HTTPClient,
	})
	if err != nil {
		return nil, err
	}
	if ws.Subprotocol() != Subprotocol {
		_ = ws.Close(websocket.StatusProtocolError, "subprotocol required")
		return nil, fmt.Errorf("protocol: server did not negotiate %s", Subprotocol)
	}
	return newConn(ws, opts, "h-"), nil
}

// Accept upgrades an HTTP request to a host connection. The caller must
// authenticate the request before calling Accept.
func Accept(w http.ResponseWriter, r *http.Request, opts Options) (*Conn, error) {
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		Subprotocols:    []string{Subprotocol},
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		return nil, err
	}
	if ws.Subprotocol() != Subprotocol {
		_ = ws.Close(websocket.StatusProtocolError, "subprotocol required")
		return nil, fmt.Errorf("protocol: client did not negotiate %s", Subprotocol)
	}
	return newConn(ws, opts, "a-"), nil
}

// Done is closed when the connection ends.
func (c *Conn) Done() <-chan struct{} { return c.done }

// Wait blocks until the connection ends and returns the close reason.
func (c *Conn) Wait() error {
	<-c.done
	return c.err()
}

// Close sends a close frame and shuts the connection down.
func (c *Conn) Close(code websocket.StatusCode, reason string) error {
	err := c.ws.Close(code, reason)
	c.shutdown(nil)
	return err
}

// CloseNow closes the underlying WebSocket immediately.
func (c *Conn) CloseNow() { c.shutdown(nil) }

func (c *Conn) nextID() string {
	return c.prefix + strconv.FormatUint(c.seq.Add(1), 16)
}

// Call sends one request and waits for its response.
func (c *Conn) Call(ctx context.Context, method string, params, result any) error {
	if ctx == nil {
		return fmt.Errorf("protocol: nil context")
	}
	if method == "" {
		return fmt.Errorf("protocol: empty method")
	}
	raw, err := marshalParams(params)
	if err != nil {
		return err
	}
	id := c.nextID()
	ch := make(chan *Response, 1)
	c.pendingMu.Lock()
	if c.closed {
		c.pendingMu.Unlock()
		return c.err()
	}
	c.pending[id] = ch
	c.pendingMu.Unlock()

	req := Request{JSONRPC: "2.0", ID: id, Method: method, Params: raw}
	data, err := json.Marshal(req)
	if err != nil {
		c.removePending(id)
		return err
	}
	if err := c.queue.enqueue(ctx, data, c.done); err != nil {
		c.removePending(id)
		return err
	}
	select {
	case resp := <-ch:
		if resp.Error != nil {
			return resp.Error
		}
		if result == nil {
			return nil
		}
		if len(resp.Result) == 0 {
			return nil
		}
		return json.Unmarshal(resp.Result, result)
	case <-ctx.Done():
		c.removePending(id)
		return ctx.Err()
	case <-c.done:
		c.removePending(id)
		return c.err()
	}
}

// Notify sends one notification.
func (c *Conn) Notify(ctx context.Context, method string, params any) error {
	if ctx == nil {
		return fmt.Errorf("protocol: nil context")
	}
	if method == "" {
		return fmt.Errorf("protocol: empty method")
	}
	raw, err := marshalParams(params)
	if err != nil {
		return err
	}
	data, err := json.Marshal(Notification{JSONRPC: "2.0", Method: method, Params: raw})
	if err != nil {
		return err
	}
	return c.queue.enqueue(ctx, data, c.done)
}

// SendStream sends one stream.event notification.
func (c *Conn) SendStream(ctx context.Context, streamID, typ string, payload any) error {
	if !ValidStreamID(streamID) {
		return fmt.Errorf("protocol: invalid stream ID")
	}
	if typ == "" {
		return fmt.Errorf("protocol: empty stream type")
	}
	var raw json.RawMessage
	if payload != nil {
		data, err := Encode(payload)
		if err != nil {
			return err
		}
		raw = data
	}
	event, err := json.Marshal(StreamEvent{StreamID: streamID, Type: typ, Payload: raw})
	if err != nil {
		return err
	}
	return c.Notify(ctx, MethodStreamEvent, json.RawMessage(event))
}

func (c *Conn) readLoop() {
	for {
		typ, data, err := c.ws.Read(context.Background())
		if err != nil {
			c.shutdown(nil)
			return
		}
		if typ != websocket.MessageText {
			c.shutdown(Errorf(ErrProtocol, "binary frames are not supported"))
			return
		}
		if int64(len(data)) > c.opts.MaxFrameBytes {
			c.shutdown(Errorf(ErrProtocol, "frame too large"))
			return
		}
		if !c.handleFrame(data) {
			return
		}
	}
}

func (c *Conn) handleFrame(data []byte) bool {
	var env struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      string          `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
		Result  json.RawMessage `json:"result"`
		Error   *RPCError       `json:"error"`
	}
	if err := json.Unmarshal(data, &env); err != nil || env.JSONRPC != "2.0" {
		c.shutdown(Errorf(ErrProtocol, "invalid JSON-RPC envelope"))
		return false
	}
	switch {
	case env.Method != "" && env.ID != "":
		if !ValidID(env.ID) {
			c.shutdown(Errorf(ErrProtocol, "invalid request ID"))
			return false
		}
		if c.opts.Handler == nil {
			c.respondError(env.ID, &RPCError{Code: CodeMethodNotFound, Message: "method not found"})
			return true
		}
		select {
		case c.sem <- struct{}{}:
			go c.runHandler(env.ID, env.Method, env.Params)
		default:
			c.respondError(env.ID, RetryableErrorf(c.opts.BusyCode, "too many in-flight requests"))
		}
		return true
	case env.Method == "" && env.ID != "":
		c.deliverResponse(env.ID, &Response{JSONRPC: "2.0", ID: env.ID, Result: env.Result, Error: env.Error})
		return true
	case env.Method != "":
		if env.Method == MethodStreamEvent {
			if c.opts.Streams == nil {
				return true
			}
			var event StreamEvent
			if err := json.Unmarshal(env.Params, &event); err != nil || !ValidStreamID(event.StreamID) {
				return true
			}
			c.opts.Streams(context.Background(), event)
			return true
		}
		if c.opts.Notifications != nil {
			c.opts.Notifications(context.Background(), env.Method, env.Params)
		}
		return true
	default:
		return true
	}
}

func (c *Conn) runHandler(id, method string, params json.RawMessage) {
	defer func() {
		<-c.sem
		if recovered := recover(); recovered != nil {
			c.respondError(id, InternalError("internal error"))
		}
	}()
	result, err := c.opts.Handler(context.Background(), method, params)
	if err != nil {
		c.respondError(id, asRPCError(err))
		return
	}
	var raw json.RawMessage
	if result != nil {
		data, encErr := Encode(result)
		if encErr != nil {
			c.respondError(id, InternalError("response too large"))
			return
		}
		raw = data
	}
	c.respond(id, &Response{JSONRPC: "2.0", ID: id, Result: raw})
}

func (c *Conn) respondError(id string, err *RPCError) {
	c.respond(id, &Response{JSONRPC: "2.0", ID: id, Error: err})
}

func (c *Conn) respond(id string, resp *Response) {
	data, err := json.Marshal(resp)
	if err != nil {
		c.shutdown(InternalError("failed to encode response"))
		return
	}
	if err := c.queue.enqueue(context.Background(), data, c.done); err != nil {
		c.shutdown(nil)
	}
}

func (c *Conn) writeLoop() {
	for {
		data, ok := c.queue.dequeue(c.done)
		if !ok {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		err := c.ws.Write(ctx, websocket.MessageText, data)
		cancel()
		if err != nil {
			c.shutdown(nil)
			return
		}
	}
}

func (c *Conn) deliverResponse(id string, resp *Response) {
	c.pendingMu.Lock()
	ch := c.pending[id]
	delete(c.pending, id)
	c.pendingMu.Unlock()
	if ch != nil {
		ch <- resp
	}
}

func (c *Conn) removePending(id string) {
	c.pendingMu.Lock()
	delete(c.pending, id)
	c.pendingMu.Unlock()
}

func (c *Conn) shutdown(err *RPCError) {
	c.closeOnce.Do(func() {
		if err == nil {
			err = Errorf(c.opts.ClosedCode, "connection closed")
		}
		c.mu.Lock()
		c.closeErr = err
		c.mu.Unlock()
		c.queue.close()

		c.pendingMu.Lock()
		c.closed = true
		pending := c.pending
		c.pending = make(map[string]chan *Response)
		c.pendingMu.Unlock()

		close(c.done)
		for _, ch := range pending {
			ch <- &Response{JSONRPC: "2.0", Error: err}
		}
		_ = c.ws.CloseNow()
	})
}

func (c *Conn) err() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closeErr != nil {
		return c.closeErr
	}
	return ErrClosed
}

func marshalParams(params any) (json.RawMessage, error) {
	if params == nil {
		return nil, nil
	}
	if raw, ok := params.(json.RawMessage); ok {
		if len(raw) > MaxControlBytes {
			return nil, fmt.Errorf("protocol: params exceed %d bytes", MaxControlBytes)
		}
		return raw, nil
	}
	data, err := Encode(params)
	if err != nil {
		return nil, err
	}
	return data, nil
}

func asRPCError(err error) *RPCError {
	var rpc *RPCError
	if errors.As(err, &rpc) {
		return rpc
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return RetryableErrorf(ErrHostTimeout, "request timed out")
	}
	if errors.Is(err, context.Canceled) {
		return Errorf(ErrStreamCanceled, "request canceled")
	}
	return InternalError("internal error")
}
