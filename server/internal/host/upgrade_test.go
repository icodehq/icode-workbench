package host

import (
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

func TestServeHostListenerAcceptsReconnects(t *testing.T) {
	agent, err := New(Options{
		DataDir: t.TempDir(), Version: "test", Logger: slog.New(slog.DiscardHandler),
		Identity: Identity{
			APIURL: "https://127.0.0.1", HostID: "hst_wsl", HostToken: "bridge", Name: "Ubuntu",
		},
		Backend: &fakeBackend{},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer agent.Close()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- agent.ServeHostListener(ctx, ln, "secret") }()

	connect := func() {
		t.Helper()
		helloCh := make(chan protocol.HostHello, 1)
		client, err := protocol.Dial(context.Background(), "ws://"+ln.Addr().String()+"/host",
			http.Header{"X-ICode-Bridge-Secret": []string{"secret"}}, protocol.Options{
				Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
					if method == protocol.MethodHostHello {
						var hello protocol.HostHello
						_ = protocol.Decode(params, &hello)
						helloCh <- hello
						return protocol.HostHelloResult{HeartbeatIntervalMS: 1000}, nil
					}
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "no"}
				},
			})
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		select {
		case hello := <-helloCh:
			if hello.HostID != "hst_wsl" {
				t.Fatalf("hello = %+v", hello)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no hello")
		}
		client.CloseNow()
	}
	connect()
	time.Sleep(100 * time.Millisecond)
	connect()
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("persistent listener did not stop on context cancel")
	}
}

func TestQuiesceRejectsNewSessionsAndWritesControlRegistry(t *testing.T) {
	dir := t.TempDir()
	agent := &Agent{
		opts: Options{DataDir: dir, Version: "test"}, logger: slog.New(slog.DiscardHandler),
	}
	if err := agent.startHostControl(); err != nil {
		t.Fatal(err)
	}
	defer agent.stopHostControl()
	if _, err := os.Stat(HostControlRegistryPath(dir)); err != nil {
		t.Fatalf("control registry missing: %v", err)
	}
	if err := QuiesceHost(context.Background(), dir); err != nil {
		t.Fatalf("quiesce: %v", err)
	}
	quiescing, err := HostControlStatus(context.Background(), dir)
	if err != nil || !quiescing {
		t.Fatalf("quiescing=%v err=%v", quiescing, err)
	}
	_, rpcErr := agent.handleRequest(context.Background(), protocol.MethodSessionCreate, json.RawMessage(`{}`))
	if rpcErr == nil {
		t.Fatal("session.create allowed while quiescing")
	}
	codeErr, ok := rpcErr.(*protocol.RPCError)
	if !ok || codeErr.Data == nil || codeErr.Data.Code != protocol.ErrHostRestarting {
		t.Fatalf("rpc error = %v", rpcErr)
	}
	_, rpcErr = agent.handleRequest(context.Background(), protocol.MethodFSBrowse, json.RawMessage(`{"path":"/tmp"}`))
	if codeErr, ok := rpcErr.(*protocol.RPCError); ok && codeErr.Data != nil && codeErr.Data.Code == protocol.ErrHostRestarting {
		t.Fatal("read-only browse was rejected during quiesce")
	}
}

func TestRemoteUpgradeRequiresExplicitOptIn(t *testing.T) {
	dir := t.TempDir()
	agent := &Agent{
		opts: Options{
			DataDir: dir, SessionDaemonRuntimeRoot: filepath.Join(dir, "runtime"),
		},
		logger: slog.New(slog.DiscardHandler),
	}
	params := protocol.HostUpgradeParams{TargetVersion: "0.106.0"}
	raw, _ := json.Marshal(params)
	if _, err := agent.handleHostUpgrade(raw); err == nil {
		t.Fatal("remote upgrade allowed without opt-in")
	}
	if caps := agent.hostCapabilitiesJSON(); !containsJSONBool(caps, "remoteUpgrade", false) {
		t.Fatalf("capabilities = %s", caps)
	}
	if err := runtime.WriteJSONAtomic(filepath.Join(dir, "remote-runtime.json"), map[string]any{
		"allowRemoteUpgrade": true,
	}); err != nil {
		t.Fatal(err)
	}
	if caps := agent.hostCapabilitiesJSON(); !containsJSONBool(caps, "remoteUpgrade", true) {
		t.Fatalf("capabilities = %s", caps)
	}
	result, err := agent.handleHostUpgrade(raw)
	if err != nil {
		t.Fatalf("opt-in upgrade: %v", err)
	}
	if accepted := result.(protocol.HostUpgradeResult); !accepted.Accepted || accepted.TargetVersion != "0.106.0" {
		t.Fatalf("result = %+v", result)
	}
	requestPath := filepath.Join(dir, "runtime", "state", "upgrade-request.json")
	var request struct {
		TargetVersion string `json:"targetVersion"`
	}
	if err := runtime.ReadJSON(requestPath, &request); err != nil || request.TargetVersion != "0.106.0" {
		t.Fatalf("request = %+v err=%v", request, err)
	}
}

func containsJSONBool(raw, key string, want bool) bool {
	var value map[string]bool
	if json.Unmarshal([]byte(raw), &value) != nil {
		return false
	}
	return value[key] == want
}
