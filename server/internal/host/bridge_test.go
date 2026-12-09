package host

import (
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestServeListenerAcceptsBridgeConnection(t *testing.T) {
	agent, err := New(Options{
		DataDir: t.TempDir(),
		Version: "test",
		Logger:  slog.New(slog.DiscardHandler),
		Identity: Identity{
			APIURL: "https://127.0.0.1", HostID: "hst_bridge",
			HostToken: "bridge", Name: "Ubuntu (WSL)",
		},
		Backend: &fakeBackend{},
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer agent.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- agent.ServeListener(ctx, ln, "test-secret")
	}()

	helloCh := make(chan protocol.HostHello, 1)
	client, err := protocol.Dial(context.Background(), "ws://"+ln.Addr().String()+"/host", http.Header{
		"X-ICode-Bridge-Secret": []string{"test-secret"},
	}, protocol.Options{
		Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
			if method == protocol.MethodHostHello {
				var hello protocol.HostHello
				if err := protocol.Decode(params, &hello); err == nil {
					helloCh <- hello
				}
				return protocol.HostHelloResult{HeartbeatIntervalMS: 1000}, nil
			}
			return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
		},
	})
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	select {
	case hello := <-helloCh:
		if hello.HostID != "hst_bridge" || hello.Platform == "" {
			t.Fatalf("hello = %+v", hello)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("host did not send hello")
	}
	client.CloseNow()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("ServeListener: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("ServeListener did not return after bridge close")
	}
}
