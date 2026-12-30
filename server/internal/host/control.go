package host

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// HostControlRecord is the discovery record for the per-host local control
// socket used by the runtime manager for quiesce/status.
type HostControlRecord struct {
	Endpoint     string `json:"endpoint"`
	TokenFile    string `json:"tokenFile"`
	PID          int    `json:"pid"`
	ProcessStart string `json:"processStart"`
	Version      string `json:"version,omitempty"`
}

type hostControlRequest struct {
	Token  string `json:"token"`
	Method string `json:"method"`
}

type hostControlResponse struct {
	OK        bool   `json:"ok"`
	Quiescing bool   `json:"quiescing"`
	Stopped   int    `json:"stopped,omitempty"`
	Error     string `json:"error,omitempty"`
}

const (
	hostControlMethodQuiesce      = "host.quiesce"
	hostControlMethodStopSessions = "host.stop-sessions"
)

func hostControlDir(dataDir string) string {
	return filepath.Join(dataDir, "sessiond")
}

// HostControlRegistryPath returns the control discovery file.
func HostControlRegistryPath(dataDir string) string {
	return filepath.Join(hostControlDir(dataDir), "host-control.json")
}

func hostControlAddress(dataDir string) string {
	sum := sha256.Sum256([]byte(dataDir))
	short := hex.EncodeToString(sum[:])[:10]
	if goruntime.GOOS == "windows" {
		return localipc.Path("icode-host-" + short)
	}
	if dir := filepath.Join(hostControlDir(dataDir), "run"); len(filepath.Join(dir, short+".sock")) <= 100 {
		return filepath.Join(dir, short+".sock")
	}
	return filepath.Join(os.TempDir(), fmt.Sprintf("icode-host-%d", os.Getuid()), short+".sock")
}

func (a *Agent) startHostControl() error {
	if a.opts.DataDir == "" || a.opts.Backend != nil {
		return nil
	}
	address := hostControlAddress(a.opts.DataDir)
	if goruntime.GOOS != "windows" {
		if err := os.MkdirAll(filepath.Dir(address), 0o700); err != nil {
			return err
		}
	}
	ln, err := localipc.Listen(address)
	if err != nil {
		return err
	}
	buf := make([]byte, 24)
	_, _ = rand.Read(buf)
	token := hex.EncodeToString(buf)
	tokenPath := filepath.Join(hostControlDir(a.opts.DataDir), "host-control.token")
	if err := runtime.WriteFileAtomic(tokenPath, []byte(token+"\n"), 0o600); err != nil {
		_ = ln.Close()
		return err
	}
	start, _ := runtime.ProcessStartTime(os.Getpid())
	record := HostControlRecord{
		Endpoint: address, TokenFile: tokenPath, PID: os.Getpid(),
		ProcessStart: start, Version: a.opts.Version,
	}
	if err := runtime.WriteJSONAtomic(HostControlRegistryPath(a.opts.DataDir), record); err != nil {
		_ = ln.Close()
		return err
	}
	a.mu.Lock()
	a.controlLn = ln
	a.controlToken = token
	a.mu.Unlock()
	go a.acceptHostControl(ln, token)
	return nil
}

func (a *Agent) acceptHostControl(ln net.Listener, token string) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func(conn net.Conn) {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
			scanner := bufio.NewScanner(conn)
			if !scanner.Scan() {
				return
			}
			var req hostControlRequest
			if json.Unmarshal(scanner.Bytes(), &req) != nil || subtle.ConstantTimeCompare([]byte(token), []byte(req.Token)) != 1 {
				_ = json.NewEncoder(conn).Encode(hostControlResponse{Error: "unauthorized"})
				return
			}
			resp := hostControlResponse{OK: true, Quiescing: a.quiescing.Load()}
			switch req.Method {
			case hostControlMethodQuiesce:
				a.quiescing.Store(true)
				resp.Quiescing = true
			case "host.resume":
				a.quiescing.Store(false)
				resp.Quiescing = false
			case hostControlMethodStopSessions:
				if a.service == nil {
					resp = hostControlResponse{Error: "session service unavailable"}
					break
				}
				a.quiescing.Store(true)
				resp.Quiescing = true
				stopCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				live := 0
				if sessions, listErr := a.service.List(stopCtx, ""); listErr != nil {
					resp = hostControlResponse{Error: listErr.Error()}
				} else {
					for _, snap := range sessions {
						if snap.State == session.StateLive || snap.State == session.StateStarting {
							live++
						}
					}
					if err := a.service.StopAllOwnerSessions(stopCtx); err != nil {
						resp = hostControlResponse{OK: false, Quiescing: true, Stopped: live, Error: err.Error()}
					} else {
						resp.Stopped = live
					}
				}
				cancel()
			case "host.status":
			default:
				resp = hostControlResponse{Error: "unsupported method"}
			}
			_ = json.NewEncoder(conn).Encode(resp)
		}(conn)
	}
}

func (a *Agent) stopHostControl() {
	a.mu.Lock()
	ln := a.controlLn
	a.controlLn = nil
	token := a.controlToken
	a.controlToken = ""
	a.mu.Unlock()
	if ln != nil {
		_ = ln.Close()
	}
	if a.opts.DataDir == "" || a.opts.Backend != nil {
		return
	}
	_ = os.Remove(HostControlRegistryPath(a.opts.DataDir))
	_ = os.Remove(filepath.Join(hostControlDir(a.opts.DataDir), "host-control.token"))
	if goruntime.GOOS != "windows" {
		_ = os.Remove(hostControlAddress(a.opts.DataDir))
	}
	_ = token
}

// QuiesceHost asks a running host to reject new session creation before a
// handover. It is best-effort: a host that is already stopping is fine.
func QuiesceHost(ctx context.Context, dataDir string) error {
	return hostControlCall(ctx, dataDir, hostControlMethodQuiesce)
}

// StopHostSessions asks the running host to stop every live session through the
// session service, finalizing durable rows before Stop & Quit tears down the
// host and daemon slots. It returns the number of sessions stopped.
func StopHostSessions(ctx context.Context, dataDir string) (int, error) {
	var resp hostControlResponse
	if err := hostControlCallRaw(ctx, dataDir, hostControlMethodStopSessions, &resp); err != nil {
		return 0, err
	}
	if !resp.OK {
		return resp.Stopped, errors.New("host control rejected stop-sessions")
	}
	return resp.Stopped, nil
}

// HostControlStatus queries the host quiesce state.
func HostControlStatus(ctx context.Context, dataDir string) (bool, error) {
	var resp hostControlResponse
	err := hostControlCallRaw(ctx, dataDir, "host.status", &resp)
	return resp.Quiescing, err
}

func hostControlCall(ctx context.Context, dataDir, method string) error {
	var resp hostControlResponse
	if err := hostControlCallRaw(ctx, dataDir, method, &resp); err != nil {
		return err
	}
	if !resp.OK {
		return errors.New("host control rejected request")
	}
	return nil
}

func hostControlCallRaw(ctx context.Context, dataDir, method string, out *hostControlResponse) error {
	if dataDir == "" {
		return errors.New("host: data dir is empty")
	}
	var record HostControlRecord
	if err := runtime.ReadJSON(HostControlRegistryPath(dataDir), &record); err != nil {
		return err
	}
	if !runtime.ProcessAlive(record.PID, record.ProcessStart) {
		return errors.New("host control process is not alive")
	}
	tokenData, err := os.ReadFile(record.TokenFile)
	if err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	conn, err := localipc.Dial(ctx, record.Endpoint)
	if err != nil {
		return err
	}
	defer conn.Close()
	deadline := time.Now().Add(5 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.After(deadline) {
		deadline = d
	}
	_ = conn.SetDeadline(deadline)
	data, err := json.Marshal(hostControlRequest{Token: strings.TrimSpace(string(tokenData)), Method: method})
	if err != nil {
		return err
	}
	if _, err := conn.Write(append(data, '\n')); err != nil {
		return err
	}
	return json.NewDecoder(conn).Decode(out)
}
