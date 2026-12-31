package bridgewire

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

var ErrClosed = errors.New("bridgewire: client closed")

// Handlers receives bridge-originated traffic. Request must not block the
// reader indefinitely; implementations should answer or return quickly.
type Handlers struct {
	Event   func(Event)
	Request func(ctx context.Context, method string, params json.RawMessage) (any, error)
	Exit    func(error)
	Log     func(string)
}

type Options struct {
	Command  []string
	Env      []string
	Handlers Handlers
	Logger   *slog.Logger
}

type callResult struct {
	result json.RawMessage
	err    error
}

type processWait struct {
	done chan struct{}
	err  error
}

type Client struct {
	stdin   io.WriteCloser
	stdout  io.Reader
	close   func()
	process *processWait

	handlers Handlers
	logger   *slog.Logger

	writeMu sync.Mutex
	mu      sync.Mutex
	pending map[string]chan callResult
	nextID  atomic.Int64
	closed  bool

	finishOnce sync.Once
	done       chan struct{}
}

// Start spawns the bridge and starts reading its stdout.
func Start(ctx context.Context, opts Options) (*Client, error) {
	_ = ctx
	if len(opts.Command) == 0 || opts.Command[0] == "" {
		return nil, fmt.Errorf("bridgewire: command is required")
	}
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	cmd := exec.Command(opts.Command[0], opts.Command[1:]...)
	cmd.Env = append(os.Environ(), opts.Env...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	// Give the child its own write end and keep the read end here. cmd.Wait
	// closes a cmd.StdoutPipe read end the instant the process exits, which
	// races the reader's final poll and can surface "file already closed"
	// instead of a clean EOF before the exit status is reported. A
	// user-provided *os.File stdout is not closed by cmd.Wait: the child's
	// exit closes the last write end and the reader observes a clean EOF.
	stdoutR, stdoutW, err := os.Pipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	cmd.Stdout = stdoutW
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		_ = stdoutR.Close()
		_ = stdoutW.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = stdoutR.Close()
		_ = stdoutW.Close()
		_ = stderr.Close()
		return nil, err
	}
	// The child inherited the write end; close the parent's copy so EOF tracks
	// the child's exit lifetime.
	_ = stdoutW.Close()

	process := &processWait{done: make(chan struct{})}
	client := newClientWithProcess(stdin, stdoutR, func() {
		_ = stdin.Close()
		go func() {
			select {
			case <-process.done:
				// The child exited and closed its write end; the reader drains
				// to EOF and closes stdoutR itself.
			case <-time.After(2 * time.Second):
				_ = cmd.Process.Kill()
				_ = stdoutR.Close()
			}
		}()
	}, opts.Handlers, opts.Logger, process)
	go func() {
		err := cmd.Wait()
		process.err = exitedError(err)
		close(process.done)
		client.finish(process.err)
	}()
	go readStderr(stderr, opts.Logger)
	return client, nil
}

func exitedError(err error) error {
	if err == nil {
		return errors.New("icode-bridge exited: exit status 0")
	}
	return fmt.Errorf("icode-bridge exited: %w", err)
}

// newClient is the transport used by Start and tests.
func newClient(stdin io.WriteCloser, stdout io.Reader, closeFn func(), handlers Handlers, logger *slog.Logger) *Client {
	return newClientWithProcess(stdin, stdout, closeFn, handlers, logger, nil)
}

func newClientWithProcess(
	stdin io.WriteCloser,
	stdout io.Reader,
	closeFn func(),
	handlers Handlers,
	logger *slog.Logger,
	process *processWait,
) *Client {
	client := &Client{
		stdin:    stdin,
		stdout:   stdout,
		close:    closeFn,
		process:  process,
		handlers: handlers,
		logger:   logger,
		pending:  make(map[string]chan callResult),
		done:     make(chan struct{}),
	}
	go client.readLoop()
	return client
}

// Done closes when the transport ends.
func (c *Client) Done() <-chan struct{} { return c.done }

// Call sends one request and waits for its response.
func (c *Client) Call(ctx context.Context, method string, params any, result any) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := c.ctxError(); err != nil {
		return err
	}
	id := c.nextID.Add(1)
	ch := make(chan callResult, 1)
	key := strconv.FormatInt(id, 10)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return ErrClosed
	}
	c.pending[key] = ch
	c.mu.Unlock()

	frame := map[string]any{"jsonrpc": "2.0", "id": id, "method": method}
	if params != nil {
		frame["params"] = params
	}
	if err := c.writeFrame(frame); err != nil {
		c.removePending(key)
		return err
	}

	select {
	case <-ctx.Done():
		c.removePending(key)
		return ctx.Err()
	case response := <-ch:
		if response.err != nil {
			return response.err
		}
		if result == nil || len(response.result) == 0 {
			return nil
		}
		if err := json.Unmarshal(response.result, result); err != nil {
			return fmt.Errorf("bridgewire: decode %s result: %w", method, err)
		}
		return nil
	}
}

// Close closes stdin and lets the bridge exit. Pending calls fail immediately.
func (c *Client) Close() error {
	c.finish(ErrClosed)
	if c.close != nil {
		c.close()
	}
	return nil
}

func (c *Client) ctxError() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return ErrClosed
	}
	return nil
}

func (c *Client) removePending(key string) {
	c.mu.Lock()
	delete(c.pending, key)
	c.mu.Unlock()
}

func (c *Client) writeFrame(frame any) error {
	data, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if _, err := c.stdin.Write(append(data, '\n')); err != nil {
		return err
	}
	return nil
}

func (c *Client) readLoop() {
	defer func() {
		if closer, ok := c.stdout.(io.Closer); ok {
			_ = closer.Close()
		}
	}()
	scanner := bufio.NewScanner(c.stdout)
	scanner.Buffer(make([]byte, 64*1024), MaxFrameBytes+1)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		c.handleFrame(line)
	}
	err := scanner.Err()
	if err == nil {
		err = io.EOF
	}
	// A clean EOF or a torn-down read end both mean the output stream ended;
	// give cmd.Wait a bounded chance to report the real exit status instead
	// of treating the read end closing as a generic stream error.
	if !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrClosed) {
		c.finish(fmt.Errorf("icode-bridge output ended: %w", err))
		return
	}
	c.finish(c.preferredExitError(fmt.Errorf("icode-bridge output ended: %w", err)))
}

// preferredExitError gives cmd.Wait a short bounded chance to report the
// process exit status before falling back to the stdout stream error.
func (c *Client) preferredExitError(fallback error) error {
	if c.process == nil {
		return fallback
	}
	select {
	case <-c.process.done:
		if c.process.err != nil {
			return c.process.err
		}
		return fallback
	case <-c.done:
		// The client was already finished (for example Close tore down the
		// reader); no need to wait for the process.
		return fallback
	case <-time.After(time.Second):
		return fallback
	}
}

type wireFrame struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
	Result  json.RawMessage `json:"result"`
	Error   *RPCError       `json:"error"`
}

func (c *Client) handleFrame(line []byte) {
	var frame wireFrame
	if err := json.Unmarshal(line, &frame); err != nil {
		c.log("invalid bridge frame")
		return
	}
	if frame.Method != "" {
		if len(frame.ID) == 0 || string(frame.ID) == "null" {
			c.handleNotification(frame.Method, frame.Params)
			return
		}
		go c.handleRequest(frame.ID, frame.Method, frame.Params)
		return
	}
	if len(frame.ID) == 0 {
		return
	}
	key := rawIDKey(frame.ID)
	c.mu.Lock()
	pending := c.pending[key]
	delete(c.pending, key)
	c.mu.Unlock()
	if pending == nil {
		return
	}
	if frame.Error != nil {
		pending <- callResult{err: frame.Error}
		return
	}
	pending <- callResult{result: frame.Result}
}

func (c *Client) handleNotification(method string, params json.RawMessage) {
	if method == "event" {
		var event Event
		if err := json.Unmarshal(params, &event); err != nil {
			c.log("invalid bridge event")
			return
		}
		if c.handlers.Event != nil {
			c.handlers.Event(event)
		}
		return
	}
	c.log("ignored bridge notification " + method)
}

func (c *Client) handleRequest(id json.RawMessage, method string, params json.RawMessage) {
	response := map[string]any{"jsonrpc": "2.0", "id": id}
	if c.handlers.Request == nil {
		response["error"] = map[string]any{"code": -32601, "message": "method not found"}
		_ = c.writeFrame(response)
		return
	}
	result, err := c.handlers.Request(context.Background(), method, params)
	if err != nil {
		var rpc *RPCError
		if errors.As(err, &rpc) {
			response["error"] = map[string]any{"code": rpc.Code, "message": rpc.Message, "data": rpc.Data}
		} else {
			response["error"] = map[string]any{"code": -32603, "message": err.Error()}
		}
	} else {
		response["result"] = result
	}
	if err := c.writeFrame(response); err != nil {
		c.log("failed to answer bridge request " + method)
	}
}

func (c *Client) log(message string) {
	if c.handlers.Log != nil {
		c.handlers.Log(message)
		return
	}
	c.logger.Debug(message)
}

func (c *Client) finish(err error) {
	c.finishOnce.Do(func() {
		c.mu.Lock()
		c.closed = true
		pending := c.pending
		c.pending = make(map[string]chan callResult)
		c.mu.Unlock()
		for _, ch := range pending {
			ch <- callResult{err: err}
		}
		close(c.done)
		if c.handlers.Exit != nil {
			c.handlers.Exit(err)
		}
	})
}

func rawIDKey(raw json.RawMessage) string {
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return text
	}
	var number json.Number
	if err := json.Unmarshal(raw, &number); err == nil {
		return number.String()
	}
	return string(raw)
}

func readStderr(stderr io.Reader, logger *slog.Logger) {
	scanner := bufio.NewScanner(stderr)
	scanner.Buffer(make([]byte, 4096), 64*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if len(line) > 2000 {
			line = line[:2000]
		}
		logger.Warn("icode-bridge stderr", "line", line)
	}
}
