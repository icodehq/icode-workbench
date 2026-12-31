package sessiond

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

// ClientOptions configures a sessiond slot client.
type ClientOptions struct {
	Token              string
	Client             string
	ClientVersion      string
	HostID             string
	ProtocolMin        int
	ProtocolMax        int
	CapabilitiesWanted []string
}

type callResult struct {
	result json.RawMessage
	err    error
}

type wireFrame struct {
	ID     string             `json:"id"`
	Method string             `json:"method"`
	Result json.RawMessage    `json:"result"`
	Error  *protocol.RPCError `json:"error"`
	Params json.RawMessage    `json:"params"`
}

type eventSub struct {
	out           chan Event
	queue         []Event
	notify        chan struct{}
	closing       bool
	done          chan struct{}
	incarnationID string
}

// eventKey scopes buffered events to one incarnation of a session. Daemon
// sequence numbers restart per incarnation, so mixing generations would also
// let an old event dedupe a new one away.
type eventKey struct {
	sessionID     string
	incarnationID string
}

// Client is one connection to a session owner slot. It owns the ordered event
// stream, subscription multiplexing, activity updates and deferred acks.
type Client struct {
	address string
	token   string
	conn    net.Conn
	hello   HelloResult

	writeMu        sync.Mutex
	mu             sync.Mutex
	pending        map[string]chan callResult
	nextID         atomic.Int64
	closed         bool
	done           chan struct{}
	recent         map[eventKey][]Event
	subs           map[string]map[*eventSub]struct{}
	activitySubs   []chan ActivityNotification
	closedSessions map[string]map[string]bool
	deferAcks      bool
	pendingAcks    map[string]AckParams
}

// ackFlushInterval bounds how long processed-event acknowledgements are
// coalesced before an ack RPC is sent. One ack per streamed delta would queue
// an RPC, spool rewrite and registry write for every token burst.
const ackFlushInterval = 200 * time.Millisecond

// Dial connects and completes daemon.hello.
func Dial(ctx context.Context, address string, opts ClientOptions) (*Client, HelloResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if opts.Token == "" {
		return nil, HelloResult{}, errors.New("sessiond: token is required")
	}
	conn, err := localipc.Dial(ctx, address)
	if err != nil {
		return nil, HelloResult{}, err
	}
	if opts.Client == "" {
		opts.Client = "icodelet"
	}
	if opts.ProtocolMin == 0 && opts.ProtocolMax == 0 {
		opts.ProtocolMin, opts.ProtocolMax = ProtocolVersion, ProtocolVersion
	}
	c := &Client{
		address: address, token: opts.Token, conn: conn,
		pending:        make(map[string]chan callResult),
		done:           make(chan struct{}),
		recent:         make(map[eventKey][]Event),
		subs:           make(map[string]map[*eventSub]struct{}),
		closedSessions: make(map[string]map[string]bool),
		pendingAcks:    make(map[string]AckParams),
	}
	go c.readLoop()
	go c.ackLoop()
	var hello HelloResult
	err = c.Call(ctx, MethodHello, HelloParams{
		Token: opts.Token, Client: opts.Client, ClientVersion: opts.ClientVersion,
		HostID: opts.HostID, ProtocolMin: opts.ProtocolMin, ProtocolMax: opts.ProtocolMax,
		CapabilitiesWanted: opts.CapabilitiesWanted,
	}, &hello)
	if err != nil {
		_ = c.Close()
		return nil, HelloResult{}, err
	}
	c.hello = hello
	return c, hello, nil
}

func (c *Client) Hello() HelloResult { return c.hello }

func (c *Client) Address() string { return c.address }

func (c *Client) readLoop() {
	defer c.finish(nil)
	scanner := bufio.NewScanner(c.conn)
	scanner.Buffer(make([]byte, 64*1024), maxFrameBytes+1)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var frame wireFrame
		if err := json.Unmarshal(line, &frame); err != nil {
			continue
		}
		if frame.Method != "" {
			c.handleNotification(frame.Method, frame.Params)
			continue
		}
		c.mu.Lock()
		ch := c.pending[frame.ID]
		delete(c.pending, frame.ID)
		c.mu.Unlock()
		if ch == nil {
			continue
		}
		result := callResult{result: frame.Result}
		if frame.Error != nil {
			result.err = frame.Error
		}
		ch <- result
	}
	if err := scanner.Err(); err != nil {
		c.finish(err)
	}
}

func (c *Client) finish(err error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	pending := c.pending
	c.pending = make(map[string]chan callResult)
	subs := make([]*eventSub, 0)
	for _, set := range c.subs {
		for sub := range set {
			subs = append(subs, sub)
		}
	}
	c.subs = make(map[string]map[*eventSub]struct{})
	activity := c.activitySubs
	c.activitySubs = nil
	close(c.done)
	c.mu.Unlock()
	for _, ch := range pending {
		ch <- callResult{err: errors.New("sessiond: connection closed")}
	}
	for _, sub := range subs {
		sub.close()
	}
	for _, ch := range activity {
		close(ch)
	}
}

func (c *Client) Close() error {
	c.finish(context.Canceled)
	if c.conn != nil {
		return c.conn.Close()
	}
	return nil
}

// Closed reports whether the connection has ended.
func (c *Client) Closed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// Done returns a channel that is closed when the connection ends.
func (c *Client) Done() <-chan struct{} { return c.done }

func (c *Client) Call(ctx context.Context, method string, params any, result any) error {
	if ctx == nil {
		ctx = context.Background()
	}
	id := strconv.FormatInt(c.nextID.Add(1), 10)
	var paramsRaw json.RawMessage
	if params != nil {
		data, err := json.Marshal(params)
		if err != nil {
			return err
		}
		paramsRaw = data
	}
	frame := Request{ID: id, Method: method, Params: paramsRaw}
	data, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	ch := make(chan callResult, 1)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return errors.New("sessiond: client closed")
	}
	c.pending[id] = ch
	c.mu.Unlock()
	c.writeMu.Lock()
	_, writeErr := c.conn.Write(append(data, '\n'))
	c.writeMu.Unlock()
	if writeErr != nil {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return writeErr
	}
	select {
	case <-ctx.Done():
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return ctx.Err()
	case <-c.done:
		return errors.New("sessiond: connection closed")
	case res := <-ch:
		if res.err != nil {
			return res.err
		}
		if result == nil || len(res.result) == 0 {
			return nil
		}
		return json.Unmarshal(res.result, result)
	}
}

func (c *Client) handleNotification(method string, raw json.RawMessage) {
	switch method {
	case NotifyEvent:
		var event Event
		if json.Unmarshal(raw, &event) != nil {
			return
		}
		c.dispatchEvent(event)
	case NotifyActivity:
		var activity ActivityNotification
		if json.Unmarshal(raw, &activity) != nil {
			return
		}
		c.mu.Lock()
		subs := append([]chan ActivityNotification(nil), c.activitySubs...)
		c.mu.Unlock()
		for _, ch := range subs {
			select {
			case ch <- activity:
			default:
			}
		}
	case NotifyClosed:
		var ref SessionRef
		if json.Unmarshal(raw, &ref) != nil {
			return
		}
		if ref.SessionID == "" || ref.IncarnationID == "" {
			// A close without an incarnation cannot be attributed to one
			// generation of the session; latching it would close a later
			// incarnation of the same session ID.
			return
		}
		c.mu.Lock()
		c.markClosedLocked(ref.SessionID, ref.IncarnationID)
		c.mu.Unlock()
	}
}

// markClosedLocked latches one incarnation closed and closes only the
// subscriptions that were opened for that same incarnation.
func (c *Client) markClosedLocked(sessionID, incarnationID string) {
	latches := c.closedSessions[sessionID]
	if latches == nil {
		latches = make(map[string]bool)
		c.closedSessions[sessionID] = latches
	}
	latches[incarnationID] = true
	for sub := range c.subs[sessionID] {
		if sub.incarnationID != incarnationID {
			continue
		}
		sub.closing = true
		select {
		case sub.notify <- struct{}{}:
		default:
		}
	}
}

// noteIncarnationLocked drops close latches and buffered events of older
// incarnations of sessionID so they cannot accumulate for the life of the
// connection. The current incarnation's latch is kept: subscribing again to
// an already closed incarnation must still observe it.
func (c *Client) noteIncarnationLocked(sessionID, incarnationID string) {
	if sessionID == "" || incarnationID == "" {
		return
	}
	if latches := c.closedSessions[sessionID]; len(latches) > 0 {
		for other := range latches {
			if other != incarnationID {
				delete(latches, other)
			}
		}
		if len(latches) == 0 {
			delete(c.closedSessions, sessionID)
		}
	}
	for key := range c.recent {
		if key.sessionID == sessionID && key.incarnationID != incarnationID {
			delete(c.recent, key)
		}
	}
}

// noteIncarnation records that sessionID is now operating at incarnationID.
func (c *Client) noteIncarnation(sessionID, incarnationID string) {
	c.mu.Lock()
	c.noteIncarnationLocked(sessionID, incarnationID)
	c.mu.Unlock()
}

func (c *Client) dispatchEvent(event Event) {
	c.mu.Lock()
	if event.IncarnationID != "" && c.closedSessions[event.SessionID][event.IncarnationID] && event.Type != "session.exited" {
		// Events after this incarnation's closed marker are not expected;
		// keep only the terminal session.exited marker for replay.
		c.mu.Unlock()
		return
	}
	key := eventKey{sessionID: event.SessionID, incarnationID: event.IncarnationID}
	recent := append(c.recent[key], event)
	if len(recent) > 20000 {
		recent = recent[len(recent)-20000:]
	}
	c.recent[key] = recent
	for sub := range c.subs[event.SessionID] {
		if sub.closing {
			continue
		}
		if sub.incarnationID != "" && event.IncarnationID != sub.incarnationID {
			continue
		}
		sub.queue = append(sub.queue, event)
		select {
		case sub.notify <- struct{}{}:
		default:
		}
	}
	c.mu.Unlock()
}

// SubscribeActivity returns a channel of daemon activity transitions.
func (c *Client) SubscribeActivity() <-chan ActivityNotification {
	ch := make(chan ActivityNotification, 256)
	c.mu.Lock()
	if c.closed {
		close(ch)
	} else {
		c.activitySubs = append(c.activitySubs, ch)
	}
	c.mu.Unlock()
	return ch
}

// SubscribeRaw returns an ordered event stream for one session incarnation,
// starting after sinceSeq. replay events from session.attach are merged with
// buffered live events of the same incarnation and deduplicated by sequence.
// The third result reports whether the incarnation was already closed when the
// subscription was created; in that case the stream closes after the
// replay/initial events drain.
func (c *Client) SubscribeRaw(sessionID, incarnationID string, sinceSeq int64, replay []Event) (<-chan Event, func(), bool) {
	sub := &eventSub{
		out: make(chan Event, 8192), notify: make(chan struct{}, 1),
		done: make(chan struct{}), incarnationID: incarnationID,
	}
	// Merge replay + recent buffer, then sort/dedupe by seq.
	seen := make(map[int64]bool)
	var initial []Event
	add := func(events []Event) {
		for _, ev := range events {
			if ev.Seq <= sinceSeq || ev.SessionID != sessionID || seen[ev.Seq] {
				continue
			}
			if incarnationID != "" && ev.IncarnationID != incarnationID {
				continue
			}
			seen[ev.Seq] = true
			initial = append(initial, ev)
		}
	}
	add(replay)
	c.mu.Lock()
	c.noteIncarnationLocked(sessionID, incarnationID)
	if incarnationID != "" {
		add(c.recent[eventKey{sessionID: sessionID, incarnationID: incarnationID}])
	} else {
		for key, events := range c.recent {
			if key.sessionID == sessionID {
				add(events)
			}
		}
	}
	alreadyClosed := incarnationID != "" && c.closedSessions[sessionID][incarnationID]
	if alreadyClosed {
		sub.closing = true
	}
	// Sort initial by seq.
	for i := 1; i < len(initial); i++ {
		for j := i; j > 0 && initial[j-1].Seq > initial[j].Seq; j-- {
			initial[j-1], initial[j] = initial[j], initial[j-1]
		}
	}
	sub.queue = append(sub.queue, initial...)
	if c.subs[sessionID] == nil {
		c.subs[sessionID] = make(map[*eventSub]struct{})
	}
	if !alreadyClosed {
		c.subs[sessionID][sub] = struct{}{}
	}
	c.mu.Unlock()
	go sub.pump(c, sessionID)
	return sub.out, func() {
		c.mu.Lock()
		sub.closing = true
		if set := c.subs[sessionID]; set != nil {
			delete(set, sub)
		}
		c.mu.Unlock()
		select {
		case sub.notify <- struct{}{}:
		default:
		}
	}, alreadyClosed
}

func (s *eventSub) pump(c *Client, sessionID string) {
	defer close(s.out)
	defer close(s.done)
	for {
		c.mu.Lock()
		if len(s.queue) > 0 {
			ev := s.queue[0]
			s.queue = s.queue[1:]
			closing := s.closing && len(s.queue) == 0
			c.mu.Unlock()
			select {
			case s.out <- ev:
			case <-c.done:
				return
			}
			if closing {
				return
			}
			continue
		}
		closing := s.closing
		c.mu.Unlock()
		if closing {
			return
		}
		select {
		case <-s.notify:
		case <-c.done:
			return
		}
	}
}

func (s *eventSub) close() {
	closeOnce := false
	_ = closeOnce
	// The pump goroutine owns closing s.out via closing flag; consumer Close
	// just signals it.
	select {
	case s.notify <- struct{}{}:
	default:
	}
	// Mark closing under caller lock is done by client; this best-effort signal
	// is safe because pump loop checks the flag under client lock.
}

// SetDeferAcks toggles buffered acks used by host adoption two-phase commit.
func (c *Client) SetDeferAcks(deferAcks bool) {
	c.mu.Lock()
	c.deferAcks = deferAcks
	c.mu.Unlock()
}

// Ack acknowledges processed chat events. Acks are coalesced to the highest
// sequence per session and flushed by ackLoop; during adoption they stay
// buffered until CommitAcks.
func (c *Client) Ack(sessionID, incarnationID string, throughSeq int64) {
	if throughSeq <= 0 {
		return
	}
	key := sessionID + "\x00" + incarnationID
	c.mu.Lock()
	if !c.closed {
		prev := c.pendingAcks[key]
		if throughSeq > prev.ThroughSeq {
			c.pendingAcks[key] = AckParams{SessionID: sessionID, IncarnationID: incarnationID, ThroughSeq: throughSeq}
		}
	}
	c.mu.Unlock()
}

func (c *Client) ackLoop() {
	ticker := time.NewTicker(ackFlushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-c.done:
			return
		case <-ticker.C:
			c.flushAcks()
		}
	}
}

func (c *Client) flushAcks() {
	c.mu.Lock()
	deferred := c.deferAcks
	c.mu.Unlock()
	if deferred {
		return
	}
	for _, ack := range c.takePendingAcks() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = c.Call(ctx, MethodSessionAck, ack, nil)
		cancel()
	}
}

func (c *Client) takePendingAcks() []AckParams {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.pendingAcks) == 0 {
		return nil
	}
	acks := make([]AckParams, 0, len(c.pendingAcks))
	for _, ack := range c.pendingAcks {
		acks = append(acks, ack)
	}
	c.pendingAcks = make(map[string]AckParams)
	return acks
}

// CommitAcks flushes deferred acks after a candidate host becomes healthy.
func (c *Client) CommitAcks(ctx context.Context) error {
	var firstErr error
	for _, ack := range c.takePendingAcks() {
		if err := c.Call(ctx, MethodSessionAck, ack, nil); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// DropAcks discards buffered acks (rollback path).
func (c *Client) DropAcks() {
	c.mu.Lock()
	c.pendingAcks = make(map[string]AckParams)
	c.mu.Unlock()
}

// Shutdown requests daemon shutdown via RPC.
func (c *Client) Shutdown(ctx context.Context) error {
	if err := c.Call(ctx, MethodShutdown, map[string]any{}, nil); err != nil {
		// The daemon may close the connection before replying.
		return nil
	}
	return nil
}

// ListSessions returns current slot sessions.
func (c *Client) ListSessions(ctx context.Context) ([]SessionInfo, error) {
	var out []SessionInfo
	if err := c.Call(ctx, MethodSessionList, map[string]any{}, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// AttachSession returns the raw attach result.
func (c *Client) AttachSession(ctx context.Context, sessionID, incarnationID string, sinceSeq int64) (AttachResult, error) {
	var result AttachResult
	err := c.Call(ctx, MethodSessionAttach, AttachParams{SessionID: sessionID, IncarnationID: incarnationID, SinceSeq: sinceSeq}, &result)
	return result, err
}

func (c *Client) StopSession(ctx context.Context, sessionID, incarnationID string, requested bool) error {
	return c.Call(ctx, MethodSessionStop, SessionRef{SessionID: sessionID, IncarnationID: incarnationID, Requested: requested}, nil)
}

func (c *Client) RemoveSession(ctx context.Context, sessionID, incarnationID string) error {
	return c.Call(ctx, MethodSessionRemove, SessionRef{SessionID: sessionID, IncarnationID: incarnationID}, nil)
}

func (c *Client) ShutdownNoWait() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = c.Call(ctx, MethodShutdown, map[string]any{}, nil)
}

var _ = fmt.Sprintf
var _ = runtime.NowUTC
