package wslbridge

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestPumpForwardsBothDirections(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	fromA := make(chan string, 1)
	fromB := make(chan string, 1)

	serverA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		if err := conn.Write(ctx, websocket.MessageText, []byte("from-a")); err != nil {
			return
		}
		_, data, err := conn.Read(ctx)
		if err == nil {
			fromA <- string(data)
		}
	}))
	defer serverA.Close()
	serverB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		fromB <- string(data)
		_ = conn.Write(ctx, websocket.MessageText, []byte("from-b"))
	}))
	defer serverB.Close()

	clientA := dialTestWS(t, ctx, serverA.URL)
	defer clientA.CloseNow()
	clientB := dialTestWS(t, ctx, serverB.URL)
	defer clientB.CloseNow()

	pumpDone := make(chan error, 1)
	go func() { pumpDone <- pump(ctx, clientA, clientB) }()

	read := func(ch <-chan string) string {
		select {
		case value := <-ch:
			return value
		case <-ctx.Done():
			t.Fatal(ctx.Err())
			return ""
		}
	}
	if got := read(fromB); got != "from-a" {
		t.Fatalf("server B received %q", got)
	}
	if got := read(fromA); got != "from-b" {
		t.Fatalf("server A received %q", got)
	}
	cancel()
	select {
	case <-pumpDone:
	case <-time.After(2 * time.Second):
		t.Fatal("pump did not stop")
	}
}

func dialTestWS(t *testing.T, ctx context.Context, serverURL string) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(serverURL, "http")
	conn, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	return conn
}
