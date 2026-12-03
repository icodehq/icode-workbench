package protocol

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func startPair(t *testing.T, clientOpts, serverOpts Options) (*Conn, *Conn) {
	t.Helper()
	serverConn := make(chan *Conn, 1)
	serverErr := make(chan error, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := Accept(w, r, serverOpts)
		if err != nil {
			serverErr <- err
			return
		}
		serverConn <- conn
	}))
	t.Cleanup(srv.Close)
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	client, err := Dial(context.Background(), url, nil, clientOpts)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	t.Cleanup(func() { client.CloseNow() })
	select {
	case conn := <-serverConn:
		t.Cleanup(conn.CloseNow)
		return client, conn
	case err := <-serverErr:
		t.Fatalf("Accept: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("server did not accept")
	}
	return nil, nil
}

func TestCallBothDirections(t *testing.T) {
	client, server := startPair(t,
		Options{Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
			if method != "client.ping" {
				return nil, fmt.Errorf("unexpected method %q", method)
			}
			return map[string]string{"from": "client"}, nil
		}},
		Options{Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
			if method != "server.ping" {
				return nil, fmt.Errorf("unexpected method %q", method)
			}
			return map[string]string{"from": "server"}, nil
		}},
	)
	var serverResult map[string]string
	if err := client.Call(context.Background(), "server.ping", nil, &serverResult); err != nil {
		t.Fatalf("client Call: %v", err)
	}
	if serverResult["from"] != "server" {
		t.Fatalf("server result = %v", serverResult)
	}
	var clientResult map[string]string
	if err := server.Call(context.Background(), "client.ping", nil, &clientResult); err != nil {
		t.Fatalf("server Call: %v", err)
	}
	if clientResult["from"] != "client" {
		t.Fatalf("client result = %v", clientResult)
	}
}

func TestNestedRequest(t *testing.T) {
	var client *Conn
	client, server := startPair(t,
		Options{Handler: func(ctx context.Context, method string, params json.RawMessage) (any, error) {
			if method != "outer" {
				return nil, fmt.Errorf("unexpected method %q", method)
			}
			var inner map[string]string
			if err := client.Call(ctx, "inner", nil, &inner); err != nil {
				return nil, err
			}
			return inner, nil
		}},
		Options{Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
			if method != "inner" {
				return nil, fmt.Errorf("unexpected method %q", method)
			}
			return map[string]string{"value": "nested"}, nil
		}},
	)
	var result map[string]string
	if err := server.Call(context.Background(), "outer", nil, &result); err != nil {
		t.Fatalf("server Call: %v", err)
	}
	if result["value"] != "nested" {
		t.Fatalf("result = %v", result)
	}
}

func TestNotificationsAndStreams(t *testing.T) {
	clientNotes := make(chan string, 1)
	clientStreams := make(chan StreamEvent, 1)
	serverNotes := make(chan string, 1)
	serverStreams := make(chan StreamEvent, 1)
	client, server := startPair(t,
		Options{
			Notifications: func(_ context.Context, method string, params json.RawMessage) {
				clientNotes <- method
			},
			Streams: func(_ context.Context, event StreamEvent) {
				clientStreams <- event
			},
		},
		Options{
			Notifications: func(_ context.Context, method string, params json.RawMessage) {
				serverNotes <- method
			},
			Streams: func(_ context.Context, event StreamEvent) {
				serverStreams <- event
			},
		},
	)
	if err := server.Notify(context.Background(), "test.note", map[string]string{"x": "y"}); err != nil {
		t.Fatal(err)
	}
	select {
	case method := <-clientNotes:
		if method != "test.note" {
			t.Fatalf("method = %q", method)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("client notification not received")
	}
	streamID := NewStreamID()
	if err := server.SendStream(context.Background(), streamID, StreamTerminalData, TerminalDataEvent{DataB64: "aGk="}); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-clientStreams:
		if event.StreamID != streamID || event.Type != StreamTerminalData {
			t.Fatalf("event = %+v", event)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("client stream not received")
	}
	if err := client.Notify(context.Background(), "client.note", nil); err != nil {
		t.Fatal(err)
	}
	select {
	case method := <-serverNotes:
		if method != "client.note" {
			t.Fatalf("method = %q", method)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("server notification not received")
	}
	if err := client.SendStream(context.Background(), streamID, StreamTerminalSnapshotDone, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-serverStreams:
		if event.StreamID != streamID || event.Type != StreamTerminalSnapshotDone {
			t.Fatalf("event = %+v", event)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("server stream not received")
	}
}

func TestCloseFailsPendingCall(t *testing.T) {
	block := make(chan struct{})
	client, server := startPair(t,
		Options{},
		Options{Handler: func(context.Context, string, json.RawMessage) (any, error) {
			<-block
			return nil, nil
		}},
	)
	done := make(chan error, 1)
	go func() {
		done <- client.Call(context.Background(), "block", nil, nil)
	}()
	time.Sleep(50 * time.Millisecond)
	server.CloseNow()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Call returned nil after close")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Call did not fail after close")
	}
	close(block)
}

func TestProviderCredentialRedaction(t *testing.T) {
	cred := ProviderCredential{
		ID: "prv_x", Harness: "claude", Name: "test", BaseURL: "https://example.invalid",
		Model: "m", APIKey: "sk-secret",
	}
	data, err := json.Marshal(cred)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "sk-secret") {
		t.Fatal("JSON must carry the key")
	}
	for _, value := range []string{
		fmt.Sprintf("%v", cred), fmt.Sprintf("%+v", cred), fmt.Sprintf("%#v", cred),
		fmt.Sprintf("%s", cred), cred.String(), cred.GoString(),
	} {
		if strings.Contains(value, "sk-secret") {
			t.Fatalf("formatting leaked key: %s", value)
		}
	}
	if strings.Contains(cred.Redacted().APIKey, "sk-secret") {
		t.Fatal("Redacted leaked key")
	}
}

func TestValidIDs(t *testing.T) {
	if !ValidID("a-0123456789abcdef") || ValidID("bad/id") || ValidID("") {
		t.Fatal("ValidID mismatch")
	}
	id := NewStreamID()
	if !ValidStreamID(id) {
		t.Fatalf("stream ID invalid: %q", id)
	}
	if ValidStreamID("str_short") {
		t.Fatal("short stream ID accepted")
	}
}

func TestCallTimeout(t *testing.T) {
	release := make(chan struct{})
	client, _ := startPair(t,
		Options{},
		Options{Handler: func(context.Context, string, json.RawMessage) (any, error) {
			<-release
			return nil, nil
		}},
	)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	err := client.Call(ctx, "slow", nil, nil)
	if err == nil || !strings.Contains(err.Error(), "context deadline") {
		t.Fatalf("Call timeout = %v", err)
	}
	close(release)
}

func TestSendStreamRejectsBadID(t *testing.T) {
	client, _ := startPair(t, Options{}, Options{})
	if err := client.SendStream(context.Background(), "bad", StreamTerminalData, nil); err == nil {
		t.Fatal("bad stream ID accepted")
	}
}

func TestMaxHandlersBusy(t *testing.T) {
	release := make(chan struct{})
	client, _ := startPair(t, Options{}, Options{
		MaxHandlers: 1,
		BusyCode:    ErrHostBusy,
		Handler: func(context.Context, string, json.RawMessage) (any, error) {
			<-release
			return nil, nil
		},
	})
	first := make(chan error, 1)
	go func() { first <- client.Call(context.Background(), "one", nil, nil) }()
	time.Sleep(50 * time.Millisecond)
	err := client.Call(context.Background(), "two", nil, nil)
	var rpc *RPCError
	if err == nil {
		t.Fatal("second call unexpectedly succeeded")
	}
	if !errors.As(err, &rpc) || rpc.Data == nil || rpc.Data.Code != ErrHostBusy {
		t.Fatalf("second call error = %v", err)
	}
	close(release)
	<-first
}
