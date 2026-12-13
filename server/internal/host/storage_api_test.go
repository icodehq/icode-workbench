package host

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/api"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/storage"
)

func TestStorageRPCsOverTheAPI(t *testing.T) {
	app, err := api.New(api.Options{
		DataDir: t.TempDir(), MasterKey: bytes.Repeat([]byte{5}, 32), AdminToken: "admin_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	server := httptest.NewTLSServer(app.Handler())
	defer server.Close()
	caPath := writeServerCA(t, server)

	status, body := adminPostWithClient(t, server, server.Client(), "/v1/enrollment-tokens", nil)
	if status != http.StatusOK {
		t.Fatalf("enrollment token: %d %s", status, body)
	}
	var tokenResponse struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &tokenResponse); err != nil {
		t.Fatal(err)
	}
	hostDir := t.TempDir()
	identity, err := Enroll(context.Background(), EnrollOptions{
		APIURL: server.URL, Token: tokenResponse.Token, Name: "storage-host",
		DataDir: hostDir, Version: "test", CAFile: caPath, Client: server.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hostDir, "host.db"), []byte{}, 0o600); err != nil {
		t.Fatal(err)
	}
	locationFile := filepath.Join(t.TempDir(), storage.LocationFileName)
	agent, err := New(Options{
		DataDir: hostDir, WorktreeRoot: storage.DefaultWorktreeRoot(hostDir),
		LocationFile: locationFile,
		Identity:     identity, Backend: &fakeBackend{snapshot: session.Snapshot{ID: "ses_storage"}},
		Version: "test", CAFile: caPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	agent.moveExit = func() {}
	defer agent.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = agent.Run(ctx) }()
	waitOnlineClient(t, server, server.Client(), identity.HostID)

	req, _ := http.NewRequest(http.MethodGet, server.URL+"/v1/hosts/"+identity.HostID+"/storage", nil)
	req.Header.Set("Authorization", "Bearer admin_test")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("storage info: %d %s", resp.StatusCode, data)
	}
	var info protocol.StorageInfoResult
	if err := json.Unmarshal(data, &info); err != nil {
		t.Fatal(err)
	}
	if info.DataDir != hostDir || !info.CanMove {
		t.Fatalf("info = %+v", info)
	}

	target := filepath.Join(t.TempDir(), "new-data")
	status, body = adminPostWithClient(t, server, server.Client(),
		"/v1/hosts/"+identity.HostID+"/storage/move", protocol.StorageMoveParams{DataDir: target})
	if status != http.StatusOK {
		t.Fatalf("storage move: %d %s", status, body)
	}
	var moved protocol.StorageMoveResult
	if err := json.Unmarshal(body, &moved); err != nil {
		t.Fatal(err)
	}
	if !moved.Restarting || moved.DataDir != target {
		t.Fatalf("move = %+v", moved)
	}
	pending, err := storage.LoadPending(storage.PendingPath(locationFile))
	if err != nil {
		t.Fatal(err)
	}
	if pending.To.DataDir != target || pending.From.DataDir != hostDir {
		t.Fatalf("pending = %+v", pending)
	}
}
