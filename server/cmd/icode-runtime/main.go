// Command icode-runtime is the stable launcher and manager CLI for the iCode
// per-user runtime. `launch`/`ensure` starts the on-demand manager; `manager`
// is the internal long-lived supervisor; the remaining subcommands are the
// authenticated local control plane used by the desktop shell, CLI and tests.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/host"
	"github.com/icodehq/icode-workbench/server/internal/localipc"
	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/runtimectl"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

var version = "dev"

type commonFlags struct {
	profileDir   string
	runtimeRoot  string
	version      string
	fromVersion  string
	apiBin       string
	hostBin      string
	sessiondBin  string
	launcherBin  string
	bridgeNode   string
	bridgeScript string
	bridgeEnv    string
	mobileListen string
	idleTimeout  time.Duration
	atLogin      bool
	hostMode     bool
	json         bool
	noSpawn      bool
}

// idleTimeoutFromEnv reads ICODE_RUNTIME_IDLE_TIMEOUT as a test/dev override
// for --idle-timeout. Unset, invalid or non-positive values return 0 so the
// manager keeps its production default (30 minutes).
func idleTimeoutFromEnv() time.Duration {
	raw := strings.TrimSpace(os.Getenv("ICODE_RUNTIME_IDLE_TIMEOUT"))
	if raw == "" {
		return 0
	}
	value, err := time.ParseDuration(raw)
	if err != nil || value <= 0 {
		return 0
	}
	return value
}

func (c *commonFlags) register(fs *flag.FlagSet) {
	fs.StringVar(&c.profileDir, "profile-dir", os.Getenv("ICODE_PROFILE_DIR"), "iCode profile directory")
	fs.StringVar(&c.runtimeRoot, "runtime-root", os.Getenv("ICODE_RUNTIME_DIR"), "runtime version root")
	fs.StringVar(&c.version, "version", version, "runtime version")
	fs.StringVar(&c.fromVersion, "from-version", os.Getenv("ICODE_FROM_VERSION"), "version being upgraded from for first-boot continuity")
	fs.StringVar(&c.apiBin, "api-bin", "", "override icode-api binary")
	fs.StringVar(&c.hostBin, "host-bin", "", "override icodelet binary")
	fs.StringVar(&c.sessiondBin, "sessiond-bin", "", "override icode-sessiond binary")
	fs.StringVar(&c.launcherBin, "launcher-bin", "", "override stable launcher binary")
	fs.StringVar(&c.bridgeNode, "bridge-node", os.Getenv("ICODE_BRIDGE_NODE"), "Node executable for chat bridge")
	fs.StringVar(&c.bridgeScript, "bridge-script", os.Getenv("ICODE_BRIDGE_SCRIPT"), "bridge entry script")
	fs.StringVar(&c.bridgeEnv, "bridge-env", os.Getenv("ICODE_BRIDGE_ENV"), "JSON bridge extra environment")
	fs.StringVar(&c.mobileListen, "mobile-listen", os.Getenv("ICODE_MOBILE_LISTEN"), "mobile companion listen address")
	fs.DurationVar(&c.idleTimeout, "idle-timeout", idleTimeoutFromEnv(), "manager idle timeout (0 = default)")
	fs.BoolVar(&c.atLogin, "at-login", false, "invoked by the optional login item")
	fs.BoolVar(&c.hostMode, "host-mode", false, "run only host + session daemon slots (remote host service)")
	fs.BoolVar(&c.json, "json", true, "print JSON output")
	fs.BoolVar(&c.noSpawn, "no-spawn", false, "do not spawn the manager")
}

func (c *commonFlags) paths() runtime.Paths {
	return runtime.ResolvePaths(c.profileDir, c.runtimeRoot)
}

func (c *commonFlags) managerArgs() []string {
	args := []string{
		"--profile-dir", c.paths().ProfileDir,
		"--runtime-root", c.paths().RuntimeRoot,
		"--version", c.version,
		"--from-version", c.fromVersion,
		"--bridge-env", c.bridgeEnv,
	}
	if c.apiBin != "" {
		args = append(args, "--api-bin", c.apiBin)
	}
	if c.hostBin != "" {
		args = append(args, "--host-bin", c.hostBin)
	}
	if c.sessiondBin != "" {
		args = append(args, "--sessiond-bin", c.sessiondBin)
	}
	if c.launcherBin != "" {
		args = append(args, "--launcher-bin", c.launcherBin)
	}
	if c.bridgeNode != "" {
		args = append(args, "--bridge-node", c.bridgeNode)
	}
	if c.bridgeScript != "" {
		args = append(args, "--bridge-script", c.bridgeScript)
	}
	if c.mobileListen != "" {
		args = append(args, "--mobile-listen", c.mobileListen)
	}
	if c.idleTimeout > 0 {
		args = append(args, "--idle-timeout", c.idleTimeout.String())
	}
	if c.hostMode {
		args = append(args, "--host-mode")
	}
	return args
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		args = []string{"launch"}
	} else if strings.HasPrefix(args[0], "-") {
		// The stable launcher/login item invokes flags without a subcommand.
		args = append([]string{"launch"}, args...)
	}
	cmd := args[0]
	rest := args[1:]
	var err error
	switch cmd {
	case "launch", "ensure":
		err = cmdLaunch(rest)
	case "manager":
		err = cmdManager(rest)
	case "status":
		err = cmdStatus(rest)
	case "keepalive":
		err = cmdKeepalive(rest)
	case "stage":
		err = cmdStage(rest)
	case "apply":
		err = cmdApply(rest)
	case "restart-api":
		err = cmdRestartAPI(rest)
	case "handover-host":
		err = cmdHandoverHost(rest)
	case "prefer-daemon":
		err = cmdPreferDaemon(rest)
	case "stop-all":
		err = cmdStopAll(rest)
	case "shutdown-manager":
		err = cmdShutdownManager(rest)
	case "downgrade-check":
		err = cmdDowngradeCheck(rest)
	case "downgrade-prepare":
		err = cmdDowngradePrepare(rest)
	case "continuity-ack":
		err = cmdContinuity(rest, true)
	case "continuity-shown":
		err = cmdContinuity(rest, false)
	case "continuity", "continuity-status":
		err = cmdContinuityStatus(rest)
	case "login-start":
		err = cmdLoginStart(rest)
	case "gc":
		err = cmdGC(rest)
	case "rollback":
		err = cmdRollback(rest)
	case "restart-impact":
		err = cmdRestartImpact(rest)
	case "update-policy":
		err = cmdUpdatePolicy(rest)
	case "versions":
		err = cmdVersions(rest)
	case "version", "--version":
		fmt.Println(version)
		return
	case "help", "-h", "--help":
		usage()
		return
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n", cmd)
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "icode-runtime:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintf(os.Stderr, `usage: icode-runtime <command> [flags]

commands:
  launch / ensure      start the runtime on demand and wait until API is ready
  manager              run the runtime manager process (internal)
  status               print runtime status JSON
  keepalive            refresh the manager idle timer (never spawns a manager)
  stage                stage a runtime payload directory
  apply                switch to a staged version with rollback
  restart-api          restart icode-api (optionally to --version)
  handover-host        hand over icodelet host (optionally to --version)
  prefer-daemon        prefer a staged session daemon version for new sessions
  stop-all             explicit Stop & Quit: stop sessions, host, API and manager
  shutdown-manager     stop only the manager process (runtime keeps running)
  downgrade-check      check cross-architecture downgrade requirements
  downgrade-prepare    restore pre-continuity state and write downgrade backup
  login-start          status|enable|disable optional login autostart
  gc                   garbage collect unused version slots
  rollback             switch back to the previous runtime version
  restart-impact       show what an update/restart would do
  update-policy        set or clear forced/security update policy
  versions             list staged runtime versions
`)
}

func printJSON(v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	fmt.Println(string(data))
	return nil
}

func managerRunning(ctx context.Context, paths runtime.Paths) bool {
	if _, err := runtimectl.Call(ctx, paths, runtimectl.MethodStatus, nil); err == nil {
		return true
	}
	return false
}

func ensureManager(ctx context.Context, flags *commonFlags) error {
	paths := flags.paths()
	if managerRunning(ctx, paths) {
		return nil
	}
	if flags.noSpawn {
		return errors.New("runtime manager is not running")
	}
	for _, dir := range []string{paths.LogsDir(), paths.StateDir()} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	if flags.atLogin {
		// Re-check login setting and desired-stopped inside the launcher so
		// the login item is fully inert unless explicitly enabled.
		if !runtime.ReadLoginStartSetting(paths).LoginStart {
			return nil
		}
		if _, err := os.Stat(paths.DesiredFile()); err == nil {
			return nil
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	args := append([]string{"manager"}, flags.managerArgs()...)
	logPath := filepath.Join(paths.LogsDir(), "manager.log")
	_, err = runtime.StartDetached(exe, args, nil, logPath)
	if err != nil {
		return fmt.Errorf("start runtime manager: %w", err)
	}
	deadline := time.Now().Add(15 * time.Second)
	var lastErr error
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if managerRunning(ctx, paths) {
			return nil
		}
		// The manager may have failed before creating its socket.
		if data, err := os.ReadFile(logPath); err == nil {
			lastErr = fmt.Errorf("manager log: %s", strings.TrimSpace(string(data)))
		}
		time.Sleep(150 * time.Millisecond)
	}
	if lastErr != nil {
		return fmt.Errorf("runtime manager did not become ready: %w", lastErr)
	}
	return errors.New("runtime manager did not become ready")
}

func cmdManager(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("manager", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	if flags.version == "" {
		flags.version = version
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	mgr := runtimectl.NewManager(runtimectl.ManagerOptions{
		Paths: paths, Version: flags.version, FromVersion: flags.fromVersion,
		APIBin: flags.apiBin, HostBin: flags.hostBin, SessiondBin: flags.sessiondBin,
		LauncherBin: flags.launcherBin, BridgeNode: flags.bridgeNode,
		BridgeScript: flags.bridgeScript, BridgeEnvJSON: flags.bridgeEnv,
		MobileListen: flags.mobileListen, IdleTimeout: flags.idleTimeout,
		HostMode: flags.hostMode, Logger: logger,
	})
	ctx, cancel := signalContext()
	defer cancel()
	return mgr.Run(ctx)
}

func cmdLaunch(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("launch", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
	defer cancel()
	if flags.atLogin {
		paths := flags.paths()
		if !runtime.ReadLoginStartSetting(paths).LoginStart {
			return nil
		}
		if _, err := os.Stat(paths.DesiredFile()); err == nil {
			return nil
		}
	}
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	if flags.atLogin {
		// At login we do not clear an explicit stop marker.
		if _, err := os.Stat(flags.paths().DesiredFile()); err == nil {
			return nil
		}
	}
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodEnsure, nil, &status); err != nil {
		return err
	}
	if flags.json {
		return printJSON(status)
	}
	if status.Endpoint != nil {
		fmt.Println(status.Endpoint.APIURL)
	}
	return nil
}

func cmdKeepalive(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("keepalive", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var result map[string]any
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodKeepalive, nil, &result); err != nil {
		return err
	}
	if flags.json {
		return printJSON(result)
	}
	fmt.Println("ok")
	return nil
}

func cmdStatus(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("status", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodStatus, nil, &status); err == nil {
		return printJSON(status)
	}
	// Not running: return a useful minimal status instead of failing scripts.
	status.RuntimeRoot = paths.RuntimeRoot
	status.ProfileDir = paths.ProfileDir
	if current, err := paths.ReadCurrent(); err == nil {
		status.Current = current
	}
	if ep, err := runtime.ReadEndpoint(paths); err == nil {
		status.Endpoint = ep
	}
	if available, err := paths.Available(); err == nil {
		for v := range available {
			status.Available = append(status.Available, v)
		}
	}
	if continuity, err := runtime.ReadContinuity(paths); err == nil {
		status.Continuity = continuity
	}
	status.LoginStart = runtime.ReadLoginStartSetting(paths).LoginStart
	status.RunningSessions = len(runtime.LiveSessionsFromHostDB(paths.HostDataDir))
	if _, err := os.Stat(paths.DesiredFile()); err == nil {
		status.DesiredStopped = true
	}
	return printJSON(status)
}

func cmdStage(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("stage", flag.ExitOnError)
	flags.register(fs)
	payload := fs.String("payload-dir", "", "staged runtime payload directory")
	_ = fs.Parse(args)
	if *payload == "" {
		return errors.New("--payload-dir is required")
	}
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	var manifest runtime.Manifest
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodStage, runtimectl.StageParams{PayloadDir: *payload}, &manifest); err == nil {
		return printJSON(manifest)
	} else if managerRunning(ctx, paths) {
		return err
	}
	manifestPtr, err := runtime.StagePayload(*payload, paths)
	if err != nil {
		return err
	}
	return printJSON(manifestPtr)
}

func cmdApply(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("apply", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "staged version to apply")
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var result map[string]any
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodApply, runtimectl.VersionParams{Version: *target}, &result); err != nil {
		return err
	}
	return printJSON(result)
}

func cmdRestartAPI(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("restart-api", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "version to restart API at")
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodRestartAPI, runtimectl.VersionParams{Version: *target}, &status); err != nil {
		return err
	}
	return printJSON(status)
}

func cmdHandoverHost(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("handover-host", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "version to hand the host over to")
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodHandoverHost, runtimectl.VersionParams{Version: *target}, &status); err != nil {
		return err
	}
	return printJSON(status)
}

func cmdPreferDaemon(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("prefer-daemon", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "daemon version slot")
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodPreferDaemon, runtimectl.VersionParams{Version: *target}, &status); err != nil {
		return err
	}
	return printJSON(status)
}

func cmdStopAll(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("stop-all", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodStopAll, nil, &status); err == nil {
		return printJSON(status)
	}
	// Manager not running: stop any detached processes and daemon slots.
	if err := stopAllDirect(ctx, paths); err != nil {
		return err
	}
	_ = runtime.WriteJSONAtomic(paths.DesiredFile(), map[string]any{"stopped": true, "reason": "stop-all", "at": runtime.NowUTC()})
	return cmdStatus(args)
}

func stopAllDirect(ctx context.Context, paths runtime.Paths) error {
	// Best-effort: finalize live sessions while the host control socket is
	// still reachable, then tear detached processes and slots down.
	quiesceCtx, quiesceCancel := context.WithTimeout(ctx, 2*time.Second)
	_ = host.QuiesceHost(quiesceCtx, paths.HostDataDir)
	quiesceCancel()
	stopSessionsCtx, stopSessionsCancel := context.WithTimeout(ctx, 15*time.Second)
	_, _ = host.StopHostSessions(stopSessionsCtx, paths.HostDataDir)
	stopSessionsCancel()
	records, _ := paths.LoadProcesses()
	for _, rec := range records {
		if rec.Role == "manager" {
			continue
		}
		if runtime.ProcessAlive(rec.PID, rec.ProcessStart) {
			_ = paths.StopProcess(rec, 8*time.Second)
		}
		if rec.Role == "api" || rec.Role == "host" {
			paths.RemoveProcess(rec.Role)
		}
	}
	slotsDir := filepath.Join(paths.HostDataDir, "sessiond", "slots")
	entries, _ := os.ReadDir(slotsDir)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		path := filepath.Join(slotsDir, entry.Name())
		var reg sessiond.SlotRegistry
		if runtime.ReadJSON(path, &reg) != nil {
			continue
		}
		var token string
		if data, err := os.ReadFile(reg.TokenFile); err == nil {
			token = strings.TrimSpace(string(data))
		}
		if token != "" && runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			client, _, err := sessiond.Dial(dialCtx, reg.Endpoint, sessiond.ClientOptions{
				Token: token, Client: "icode-runtime", ClientVersion: version,
				ProtocolMin: sessiond.ProtocolVersion, ProtocolMax: sessiond.ProtocolVersion,
			})
			if err == nil {
				_ = client.Shutdown(dialCtx)
				_ = client.Close()
			}
			cancel()
		}
		if runtime.ProcessAlive(reg.PID, reg.ProcessStart) {
			_ = paths.StopProcess(runtime.ProcessRecord{Role: "sessiond", PID: reg.PID, ProcessStart: reg.ProcessStart}, 4*time.Second)
		}
		_ = os.Remove(path)
		_ = os.Remove(reg.TokenFile)
		if reg.Endpoint != "" {
			if _, statErr := os.Stat(reg.Endpoint); statErr == nil {
				_ = os.Remove(reg.Endpoint)
			}
		}
	}
	return nil
}

func cmdShutdownManager(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("shutdown-manager", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var result map[string]any
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodShutdown, nil, &result); err != nil {
		return err
	}
	return printJSON(result)
}

func cmdDowngradeCheck(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("downgrade-check", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "target version")
	_ = fs.Parse(args)
	if strings.TrimSpace(*target) == "" {
		return errors.New("--target is required")
	}
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var check runtime.DowngradeCheck
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodDowngradeCheck, runtimectl.DowngradeParams{TargetVersion: *target}, &check); err == nil {
		return printJSON(check)
	}
	check = runtime.DowngradeCheckFor(paths, *target, false)
	return printJSON(check)
}

func cmdDowngradePrepare(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("downgrade-prepare", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "target version")
	from := fs.String("from", "", "version being downgraded from")
	_ = fs.Parse(args)
	if strings.TrimSpace(*target) == "" {
		return errors.New("--target is required")
	}
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	var state runtime.DowngradeState
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodDowngradePrepare, runtimectl.DowngradeParams{TargetVersion: *target, FromVersion: *from}, &state); err == nil {
		return printJSON(state)
	}
	fromVersion := *from
	if fromVersion == "" {
		if current, err := paths.ReadCurrent(); err == nil && current.SupervisorVersion != "" {
			fromVersion = current.SupervisorVersion
		} else {
			fromVersion = version
		}
	}
	statePtr, err := runtime.DowngradePrepare(paths, *target, fromVersion)
	if err != nil {
		return err
	}
	return printJSON(statePtr)
}

func cmdContinuity(args []string, ack bool) error {
	flags := commonFlags{}
	name := "continuity-shown"
	method := runtimectl.MethodContinuityShown
	if ack {
		name = "continuity-ack"
		method = runtimectl.MethodContinuityAck
	}
	fs := flag.NewFlagSet(name, flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var state runtime.ContinuityState
	if err := runtimectl.CallJSON(ctx, paths, method, nil, &state); err == nil {
		return printJSON(state)
	}
	var ptr *runtime.ContinuityState
	var err error
	if ack {
		ptr, err = runtime.AcknowledgeContinuity(paths)
	} else {
		ptr, err = runtime.MarkContinuitySummaryShown(paths)
	}
	if err != nil {
		return err
	}
	return printJSON(ptr)
}

func cmdContinuityStatus(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("continuity", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	state, err := runtime.ReadContinuity(flags.paths())
	if err != nil {
		return err
	}
	return printJSON(state)
}

func cmdLoginStart(args []string) error {
	// Support `login-start status|enable|disable` as well as flags.
	action := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = args[0]
		args = args[1:]
	}
	flags := commonFlags{}
	fs := flag.NewFlagSet("login-start", flag.ExitOnError)
	flags.register(fs)
	enabled := fs.Bool("enable", false, "enable login start")
	disabled := fs.Bool("disable", false, "disable login start")
	_ = fs.Parse(args)
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if action == "status" || (!*enabled && !*disabled && action == "") {
		setting := runtime.ReadLoginStartSetting(paths)
		launcher := flags.launcherBin
		if launcher == "" {
			launcher = stableLauncher(paths)
		}
		return printJSON(map[string]any{
			"loginStart": setting.LoginStart,
			"artifact":   runtime.LoginStartArtifact(paths, launcher),
			"installed":  runtime.LoginStartInstalled(paths, launcher),
		})
	}
	if action == "enable" {
		*enabled = true
	}
	if action == "disable" {
		*disabled = true
	}
	if *disabled {
		if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodLoginStart, runtimectl.LoginStartParams{Enabled: false}, &map[string]any{}); err != nil {
			if _, err := runtime.SetLoginStart(paths, false, ""); err != nil {
				return err
			}
		}
		return cmdLoginStart([]string{"status"})
	}
	launcher := flags.launcherBin
	if launcher == "" {
		launcher = stableLauncher(paths)
	}
	var result map[string]any
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodLoginStart, runtimectl.LoginStartParams{Enabled: true, Launcher: launcher}, &result); err != nil {
		if _, err := runtime.SetLoginStart(paths, true, launcher); err != nil {
			return err
		}
	}
	return cmdLoginStart([]string{"status"})
}

func stableLauncher(paths runtime.Paths) string {
	if _, err := os.Stat(paths.LauncherPath()); err == nil {
		return paths.LauncherPath()
	}
	if exe, err := os.Executable(); err == nil {
		return exe
	}
	return paths.LauncherPath()
}

func cmdGC(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("gc", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var removed []string
	if err := runtimectl.CallJSON(ctx, paths, runtimectl.MethodGC, nil, &removed); err == nil {
		return printJSON(map[string]any{"removed": removed})
	}
	removed, err := paths.GC()
	if err != nil {
		return err
	}
	return printJSON(map[string]any{"removed": removed})
}

func cmdRollback(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("rollback", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var status runtime.Status
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodRollback, nil, &status); err != nil {
		return err
	}
	return printJSON(status)
}

func cmdRestartImpact(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("restart-impact", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "staged version")
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var impact runtime.RestartImpact
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodRestartImpact, runtimectl.VersionParams{Version: *target}, &impact); err != nil {
		return err
	}
	return printJSON(impact)
}

func cmdUpdatePolicy(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("update-policy", flag.ExitOnError)
	flags.register(fs)
	target := fs.String("target", "", "target version")
	mandatory := fs.Bool("mandatory", false, "security/mandatory update")
	deadlineRaw := fs.String("deadline", "", "RFC3339 deadline for restricted mode")
	reason := fs.String("reason", "", "human-readable reason")
	clear := fs.Bool("clear", false, "clear policy")
	_ = fs.Parse(args)
	params := runtimectl.UpdatePolicyParams{
		TargetVersion: *target, Mandatory: *mandatory, Reason: *reason, Clear: *clear,
	}
	if *deadlineRaw != "" {
		deadline, err := time.Parse(time.RFC3339, *deadlineRaw)
		if err != nil {
			return fmt.Errorf("invalid --deadline: %w", err)
		}
		params.Deadline = &deadline
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := ensureManager(ctx, &flags); err != nil {
		return err
	}
	var state runtime.UpdateState
	if err := runtimectl.CallJSON(ctx, flags.paths(), runtimectl.MethodUpdatePolicy, params, &state); err != nil {
		return err
	}
	return printJSON(state)
}

func cmdVersions(args []string) error {
	flags := commonFlags{}
	fs := flag.NewFlagSet("versions", flag.ExitOnError)
	flags.register(fs)
	_ = fs.Parse(args)
	paths := flags.paths()
	available, err := paths.Available()
	if err != nil {
		return err
	}
	current, _ := paths.ReadCurrent()
	return printJSON(map[string]any{"current": current, "available": available})
}

var _ = host.DefaultDataDir
var _ = localipc.ErrClosed
