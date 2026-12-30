package host

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
)

type remoteRuntimeConfig struct {
	AllowRemoteUpgrade bool `json:"allowRemoteUpgrade"`
}

func (a *Agent) remoteUpgradeAllowed() bool {
	var cfg remoteRuntimeConfig
	if runtime.ReadJSON(filepath.Join(a.opts.DataDir, "remote-runtime.json"), &cfg) != nil {
		return false
	}
	return cfg.AllowRemoteUpgrade
}

func (a *Agent) runtimeRootDir() string {
	if strings.TrimSpace(a.opts.SessionDaemonRuntimeRoot) != "" {
		return a.opts.SessionDaemonRuntimeRoot
	}
	return runtime.DefaultRuntimeRoot()
}

// handleHostUpgrade records an administrator-approved upgrade request for the
// host's runtime manager. The administrator opts in with
// <dataDir>/remote-runtime.json {"allowRemoteUpgrade": true}.
func (a *Agent) handleHostUpgrade(raw json.RawMessage) (any, error) {
	if !a.remoteUpgradeAllowed() {
		return nil, protocol.Errorf(protocol.ErrHostUnsupported,
			"remote upgrades require allowRemoteUpgrade=true on this host")
	}
	var params protocol.HostUpgradeParams
	if err := protocol.Decode(raw, &params); err != nil || strings.TrimSpace(params.TargetVersion) == "" {
		return nil, protocol.InvalidParamsError("targetVersion is required")
	}
	stateDir := filepath.Join(a.runtimeRootDir(), "state")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return nil, protocol.Errorf(protocol.ErrInternal, "upgrade request directory unavailable")
	}
	request := map[string]any{
		"targetVersion": strings.TrimSpace(params.TargetVersion),
		"requestedAt":   time.Now().UTC(),
	}
	if err := runtime.WriteJSONAtomic(filepath.Join(stateDir, "upgrade-request.json"), request); err != nil {
		return nil, protocol.Errorf(protocol.ErrInternal, "upgrade request could not be recorded")
	}
	a.logger.Info("remote host upgrade requested", "targetVersion", params.TargetVersion)
	return protocol.HostUpgradeResult{Accepted: true, TargetVersion: params.TargetVersion}, nil
}
