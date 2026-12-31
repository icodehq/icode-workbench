// Package runtimectl implements the icode-runtime manager process and its
// authenticated local control client. It owns detached API/host/sessiond
// process supervision, update staging/rollback, continuity migration and
// downgrade preparation.
package runtimectl

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

// Control request methods.
const (
	MethodEnsure           = "runtime.ensure"
	MethodStatus           = "runtime.status"
	MethodKeepalive        = "runtime.keepalive"
	MethodStage            = "runtime.stage"
	MethodApply            = "runtime.apply"
	MethodRestartAPI       = "runtime.restart-api"
	MethodHandoverHost     = "runtime.handover-host"
	MethodPreferDaemon     = "runtime.prefer-daemon"
	MethodStopAll          = "runtime.stop-all"
	MethodShutdown         = "runtime.shutdown"
	MethodDowngradeCheck   = "runtime.downgrade-check"
	MethodDowngradePrepare = "runtime.downgrade-prepare"
	MethodContinuityAck    = "runtime.continuity-ack"
	MethodContinuityShown  = "runtime.continuity-shown"
	MethodLoginStart       = "runtime.login-start"
	MethodGC               = "runtime.gc"
	MethodRollback         = "runtime.rollback"
	MethodUpdatePolicy     = "runtime.update-policy"
	MethodRestartImpact    = "runtime.restart-impact"
)

type ControlRequest struct {
	ID     string          `json:"id,omitempty"`
	Token  string          `json:"token,omitempty"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type ControlError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *ControlError) Error() string {
	if e == nil {
		return ""
	}
	return e.Code + ": " + e.Message
}

type ControlResponse struct {
	ID     string          `json:"id,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *ControlError   `json:"error,omitempty"`
}

type StageParams struct {
	PayloadDir string `json:"payloadDir"`
}
type VersionParams struct {
	Version string `json:"version,omitempty"`
}
type LoginStartParams struct {
	Enabled  bool   `json:"enabled"`
	Launcher string `json:"launcher,omitempty"`
}
type DowngradeParams struct {
	TargetVersion string `json:"targetVersion"`
	FromVersion   string `json:"fromVersion,omitempty"`
}
type UpdatePolicyParams struct {
	TargetVersion    string     `json:"targetVersion,omitempty"`
	Mandatory        bool       `json:"mandatory,omitempty"`
	Deadline         *time.Time `json:"deadline,omitempty"`
	Reason           string     `json:"reason,omitempty"`
	Clear            bool       `json:"clear,omitempty"`
	BlockNewSessions *bool      `json:"blockNewSessions,omitempty"`
	BlockNewTurns    *bool      `json:"blockNewTurns,omitempty"`
}

// ReadToken reads the manager control token.
func ReadToken(paths runtime.Paths) (string, error) {
	data, err := os.ReadFile(paths.ManagerTokenFile())
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if token == "" {
		return "", errors.New("runtimectl: manager token is empty")
	}
	return token, nil
}

// Call sends one authenticated request to the running manager.
func Call(ctx context.Context, paths runtime.Paths, method string, params any) (json.RawMessage, error) {
	token, err := ReadToken(paths)
	if err != nil {
		return nil, err
	}
	return CallWithToken(ctx, paths, token, method, params)
}

// CallWithToken is Call with an explicit token.
func CallWithToken(ctx context.Context, paths runtime.Paths, token, method string, params any) (json.RawMessage, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	conn, err := localipc.Dial(ctx, paths.ManagerSocket())
	if err != nil {
		return nil, fmt.Errorf("runtimectl: manager unavailable: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Minute))
	var raw json.RawMessage
	if params != nil {
		data, err := json.Marshal(params)
		if err != nil {
			return nil, err
		}
		raw = data
	}
	req := ControlRequest{ID: "1", Token: token, Method: method, Params: raw}
	data, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	if _, err := conn.Write(append(data, '\n')); err != nil {
		return nil, err
	}
	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 64*1024), 4<<20)
	if !scanner.Scan() {
		if err := scanner.Err(); err != nil {
			return nil, err
		}
		return nil, errors.New("runtimectl: manager closed connection")
	}
	var resp ControlResponse
	if err := json.Unmarshal(scanner.Bytes(), &resp); err != nil {
		return nil, err
	}
	if resp.Error != nil {
		return nil, resp.Error
	}
	return resp.Result, nil
}

// CallJSON decodes a control result into out.
func CallJSON(ctx context.Context, paths runtime.Paths, method string, params, out any) error {
	raw, err := Call(ctx, paths, method, params)
	if err != nil {
		return err
	}
	if out != nil && len(raw) > 0 {
		return json.Unmarshal(raw, out)
	}
	return nil
}

func validToken(expected, provided string) bool {
	if expected == "" || provided == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(expected), []byte(provided)) == 1
}
