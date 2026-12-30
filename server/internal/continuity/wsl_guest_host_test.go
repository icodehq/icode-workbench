//go:build !windows

package continuity_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// TestWSLGuestHostIndependentReconnect exercises the guest host command used
// inside WSL on Linux: it runs detached from any bridge process, publishes a
// stable registry port, and accepts repeated host connections without exiting.
func TestWSLGuestHostIndependentReconnect(t *testing.T) {
	binDir := binaries(t)
	root := t.TempDir()
	hostData := filepath.Join(root, "hostdata")
	worktreeRoot := filepath.Join(root, "worktrees")
	runtimeRoot := filepath.Join(root, "runtime")
	if err := os.MkdirAll(hostData, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(worktreeRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	registry := filepath.Join(hostData, "wsl-host.json")
	cmd := exec.Command(filepath.Join(binDir, "icodelet"), "wsl-host",
		"--data-dir", hostData,
		"--worktree-root", worktreeRoot,
		"--host-id", "hst_wsl_guest",
		"--host-name", "Ubuntu (WSL)",
		"--listen", "127.0.0.1:0",
		"--session-daemon", filepath.Join(binDir, "icode-sessiond"),
		"--runtime-root", runtimeRoot,
		"--registry", registry,
		"--secret-file", filepath.Join(hostData, "wsl-host.secret"),
	)
	cmd.Stdout = nil
	cmd.Stderr = nil
	if err := cmd.Start(); err != nil {
		t.Fatalf("start wsl-host: %v", err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		_, _ = cmd.Process.Wait()
		// The guest host keeps daemon slots alive across host restarts; with
		// no bridge/manager in this unit test, stop any test-owned slots here.
		slotDir := filepath.Join(hostData, "sessiond", "slots")
		entries, _ := os.ReadDir(slotDir)
		for _, entry := range entries {
			if !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			data, err := os.ReadFile(filepath.Join(slotDir, entry.Name()))
			if err != nil {
				continue
			}
			var reg struct {
				PID int `json:"pid"`
			}
			if json.Unmarshal(data, &reg) == nil && reg.PID > 0 {
				_ = syscall.Kill(reg.PID, syscall.SIGTERM)
			}
		}
	})
	var reg struct {
		Port int `json:"port"`
		PID  int `json:"pid"`
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		data, err := os.ReadFile(registry)
		if err == nil && json.Unmarshal(data, &reg) == nil && reg.Port > 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if reg.Port == 0 {
		t.Fatalf("wsl-host did not publish a registry port")
	}
	secretData, err := os.ReadFile(filepath.Join(hostData, "wsl-host.secret"))
	if err != nil {
		t.Fatalf("read secret: %v", err)
	}
	secret := strings.TrimSpace(string(secretData))
	if len(secret) < 16 {
		t.Fatalf("weak wsl-host secret length %d", len(secret))
	}
	if info, err := os.Stat(filepath.Join(hostData, "wsl-host.secret")); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("secret file mode = %v err=%v", info, err)
	}
	connect := func() {
		t.Helper()
		helloCh := make(chan protocol.HostHello, 1)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		client, err := protocol.Dial(ctx, "ws://127.0.0.1:"+itoa(reg.Port)+"/host",
			http.Header{"X-ICode-Bridge-Secret": []string{secret}}, protocol.Options{
				Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
					if method == protocol.MethodHostHello {
						var hello protocol.HostHello
						_ = protocol.Decode(params, &hello)
						helloCh <- hello
						return protocol.HostHelloResult{HeartbeatIntervalMS: 2000}, nil
					}
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "no"}
				},
			})
		if err != nil {
			t.Fatalf("dial guest host: %v", err)
		}
		select {
		case hello := <-helloCh:
			if hello.HostID != "hst_wsl_guest" {
				t.Fatalf("hello hostId = %q", hello.HostID)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("guest host did not send hello")
		}
		client.CloseNow()
	}
	connect()
	time.Sleep(100 * time.Millisecond)
	connect()
	// The host process is still the same after two bridge connections ended.
	if err := syscall.Kill(reg.PID, 0); err != nil {
		t.Fatalf("guest host exited after bridge disconnect: %v", err)
	}
	// An invalid secret is rejected and the host continues serving.
	wsURL := "ws://127.0.0.1:" + itoa(reg.Port) + "/host"
	if _, resp, err := websocket.Dial(context.Background(), wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"X-ICode-Bridge-Secret": []string{"wrong"}},
	}); err == nil {
		t.Fatal("invalid bridge secret accepted")
	} else if resp != nil {
		_ = resp.Body.Close()
	}
	connect()
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	_, _ = cmd.Process.Wait()
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(registry); os.IsNotExist(err) {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if _, err := os.Stat(registry); !os.IsNotExist(err) {
		t.Fatalf("registry not removed after graceful shutdown: %v", err)
	}
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}
