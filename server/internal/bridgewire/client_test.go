package bridgewire

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

type pipeHarness struct {
	client *Client
	in     *bufio.Reader
	out    *io.PipeWriter
}

func newPipeHarness(t *testing.T, handlers Handlers) *pipeHarness {
	t.Helper()
	clientIn, bridgeIn := io.Pipe()
	bridgeOut, clientOut := io.Pipe()
	client := newClient(bridgeIn, bridgeOut, func() {
		_ = bridgeIn.Close()
		_ = clientOut.Close()
	}, handlers, slog.New(slog.DiscardHandler))
	t.Cleanup(func() { _ = client.Close() })
	return &pipeHarness{client: client, in: bufio.NewReader(clientIn), out: clientOut}
}

func (h *pipeHarness) send(t *testing.T, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.out.Write(append(data, '\n')); err != nil {
		t.Fatal(err)
	}
}

func (h *pipeHarness) receive(t *testing.T) map[string]any {
	t.Helper()
	line, err := h.in.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	var frame map[string]any
	if err := json.Unmarshal([]byte(line), &frame); err != nil {
		t.Fatal(err)
	}
	return frame
}

func TestCallCorrelatesResponse(t *testing.T) {
	harness := newPipeHarness(t, Handlers{})
	go func() {
		frame := harness.receive(t)
		if frame["method"] != "ping" {
			t.Errorf("method = %v", frame["method"])
		}
		harness.send(t, map[string]any{
			"jsonrpc": "2.0",
			"id":      frame["id"],
			"result":  map[string]any{"ok": true},
		})
	}()
	var result struct {
		OK bool `json:"ok"`
	}
	if err := harness.client.Call(context.Background(), "ping", map[string]any{}, &result); err != nil {
		t.Fatal(err)
	}
	if !result.OK {
		t.Fatal("result not decoded")
	}
}

func TestBridgeRequestRoundTrip(t *testing.T) {
	requests := make(chan string, 1)
	harness := newPipeHarness(t, Handlers{
		Request: func(_ context.Context, method string, params json.RawMessage) (any, error) {
			requests <- method + ":" + string(params)
			return map[string]any{"decision": "allow"}, nil
		},
	})
	harness.send(t, map[string]any{
		"jsonrpc": "2.0",
		"id":      "bridge:1",
		"method":  "permission.request",
		"params":  map[string]any{"requestId": "perm_1"},
	})
	frame := harness.receive(t)
	if frame["id"] != "bridge:1" {
		t.Fatalf("response id = %v", frame["id"])
	}
	result, _ := frame["result"].(map[string]any)
	if result["decision"] != "allow" {
		t.Fatalf("result = %#v", frame["result"])
	}
	select {
	case request := <-requests:
		if !strings.HasPrefix(request, "permission.request:") {
			t.Fatalf("request = %q", request)
		}
	case <-time.After(time.Second):
		t.Fatal("request handler not called")
	}
}

func TestEventNotification(t *testing.T) {
	events := make(chan Event, 1)
	harness := newPipeHarness(t, Handlers{Event: func(event Event) { events <- event }})
	harness.send(t, map[string]any{
		"jsonrpc": "2.0",
		"method":  "event",
		"params": map[string]any{
			"sessionId": "ses_1",
			"seq":       3,
			"type":      "message.completed",
			"data":      map[string]any{"text": "OK"},
		},
	})
	select {
	case event := <-events:
		if event.SessionID != "ses_1" || event.Seq != 3 || event.Type != "message.completed" {
			t.Fatalf("event = %+v", event)
		}
	case <-time.After(time.Second):
		t.Fatal("event not delivered")
	}
}

func TestEOFAndCloseFailPending(t *testing.T) {
	harness := newPipeHarness(t, Handlers{})
	pending := make(chan error, 1)
	go func() {
		pending <- harness.client.Call(context.Background(), "ping", nil, nil)
	}()
	go func() {
		_, _ = harness.in.ReadString('\n')
		_ = harness.out.Close()
	}()
	select {
	case err := <-pending:
		if err == nil {
			t.Fatal("call succeeded after EOF")
		}
	case <-time.After(time.Second):
		t.Fatal("pending call did not fail")
	}
}

func TestOversizedFrameFailsPendingCall(t *testing.T) {
	harness := newPipeHarness(t, Handlers{})
	pending := make(chan error, 1)
	go func() {
		pending <- harness.client.Call(context.Background(), "ping", nil, nil)
	}()
	if frame := harness.receive(t); frame["method"] != "ping" {
		t.Fatalf("frame = %+v", frame)
	}
	go func() {
		_, _ = harness.out.Write(bytes.Repeat([]byte{'x'}, MaxFrameBytes+1))
		_ = harness.out.Close()
	}()
	select {
	case err := <-pending:
		if err == nil || !strings.Contains(err.Error(), "output ended") {
			t.Fatalf("pending call = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("oversized frame did not fail the pending call")
	}
	select {
	case <-harness.client.Done():
	case <-time.After(time.Second):
		t.Fatal("client did not close after an oversized frame")
	}
}

func TestHelperProcess(t *testing.T) {
	if os.Getenv("GO_WANT_BRIDGEWIRE_HELPER") != "1" {
		return
	}
	if msg := os.Getenv("GO_BRIDGEWIRE_STDERR"); msg != "" {
		fmt.Fprintln(os.Stderr, msg)
	}
	if os.Getenv("GO_BRIDGEWIRE_CLOSE_STDOUT") == "1" {
		_ = os.Stdout.Close()
	}
	if delay, err := time.ParseDuration(os.Getenv("GO_BRIDGEWIRE_DELAY")); err == nil && delay > 0 {
		time.Sleep(delay)
	}
	code, _ := strconv.Atoi(os.Getenv("GO_BRIDGEWIRE_EXIT"))
	os.Exit(code)
}

func helperBridgeCommand() ([]string, []string) {
	return []string{os.Args[0], "-test.run=^TestHelperProcess$", "--"}, []string{"GO_WANT_BRIDGEWIRE_HELPER=1"}
}

func TestStartKeepsExitStatusWhenStdoutClosesFirst(t *testing.T) {
	exitErr := make(chan error, 1)
	command, env := helperBridgeCommand()
	env = append(env,
		"GO_BRIDGEWIRE_EXIT=7",
		"GO_BRIDGEWIRE_CLOSE_STDOUT=1",
		"GO_BRIDGEWIRE_DELAY=150ms",
		"GO_BRIDGEWIRE_STDERR=bridge-stderr-tail",
	)
	client, err := Start(context.Background(), Options{
		Command:  command,
		Env:      env,
		Handlers: Handlers{Exit: func(err error) { exitErr <- err }},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	select {
	case err := <-exitErr:
		if err == nil {
			t.Fatal("exit error is nil")
		}
		if !strings.Contains(err.Error(), "icode-bridge exited: exit status 7") {
			t.Fatalf("exit error = %v, want exit status 7", err)
		}
		if strings.Contains(err.Error(), "output ended") {
			t.Fatalf("exit error = %v, want process status instead of EOF fallback", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for bridge exit")
	}
	select {
	case <-client.Done():
	case <-time.After(time.Second):
		t.Fatal("client Done did not close after exit")
	}
}

func TestStartReportsZeroExitStatus(t *testing.T) {
	exitErr := make(chan error, 1)
	command, env := helperBridgeCommand()
	env = append(env, "GO_BRIDGEWIRE_EXIT=0")
	client, err := Start(context.Background(), Options{
		Command:  command,
		Env:      env,
		Handlers: Handlers{Exit: func(err error) { exitErr <- err }},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	select {
	case err := <-exitErr:
		if err == nil || !strings.Contains(err.Error(), "icode-bridge exited: exit status 0") {
			t.Fatalf("exit error = %v, want exit status 0", err)
		}
		if strings.Contains(err.Error(), "output ended") {
			t.Fatalf("exit error = %v, want process status instead of EOF fallback", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for bridge exit")
	}
}

func TestStartReportsNaturalExitStatus(t *testing.T) {
	exitErr := make(chan error, 1)
	command, env := helperBridgeCommand()
	env = append(env, "GO_BRIDGEWIRE_EXIT=7")
	client, err := Start(context.Background(), Options{
		Command:  command,
		Env:      env,
		Handlers: Handlers{Exit: func(err error) { exitErr <- err }},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	select {
	case <-client.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for bridge exit")
	}
	select {
	case err := <-exitErr:
		if err == nil {
			t.Fatal("exit error is nil")
		}
		if !strings.Contains(err.Error(), "icode-bridge exited: exit status 7") {
			t.Fatalf("exit error = %v, want exit status 7", err)
		}
		if strings.Contains(err.Error(), "output ended") {
			t.Fatalf("exit error = %v, want process status instead of EOF fallback", err)
		}
	case <-time.After(time.Second):
		t.Fatal("exit handler not called")
	}
}

func TestCloseClosesDonePromptlyWhileProcessLives(t *testing.T) {
	exitErr := make(chan error, 1)
	clientIn, bridgeIn := io.Pipe()
	bridgeOut, clientOut := io.Pipe()
	process := &processWait{done: make(chan struct{})}
	client := newClientWithProcess(bridgeIn, bridgeOut, func() {
		_ = clientIn.Close()
		_ = bridgeIn.Close()
		_ = clientOut.Close()
	}, Handlers{Exit: func(err error) { exitErr <- err }}, slog.New(slog.DiscardHandler), process)

	start := time.Now()
	if err := client.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-client.Done():
	case <-time.After(time.Second):
		t.Fatal("Done did not close promptly after Close")
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("Done took %v after Close, want <= 1s", elapsed)
	}
	select {
	case err := <-exitErr:
		if !errors.Is(err, ErrClosed) {
			t.Fatalf("exit error = %v, want ErrClosed", err)
		}
	case <-time.After(time.Second):
		t.Fatal("exit handler not called")
	}
}
