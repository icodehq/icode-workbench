// Command icode-sessiond runs one session ownership slot. It owns PTY and
// chat bridge processes for its assigned sessions, streams ordered events to
// icodelet, and survives host/API/UI restarts until sessions finish or the
// user explicitly stops them.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/runtime"
	"github.com/icodehq/icode-workbench/server/internal/sessiond"
)

type bridgeConfig struct {
	Command []string `json:"command"`
	Env     []string `json:"env"`
}

func main() {
	var (
		hostData     = flag.String("host-data", "", "host data directory")
		runtimeRoot  = flag.String("runtime-root", "", "runtime root directory")
		slotID       = flag.String("slot-id", "", "slot identifier")
		version      = flag.String("version", "dev", "daemon version")
		idleTimeout  = flag.Duration("idle-timeout", 5*time.Minute, "idle exit timeout")
		spoolMax     = flag.Int64("spool-max-bytes", 64<<20, "per-session event spool quota")
		activityRoot = flag.String("activity-root", "", "activity ingress state root")
		bridgeJSON   = flag.String("bridge-json", "", "JSON bridge command/env")
		protocolMin  = flag.Int("protocol-min", 0, "minimum protocol version")
		protocolMax  = flag.Int("protocol-max", 0, "maximum protocol version")
	)
	flag.Parse()
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if strings.TrimSpace(*hostData) == "" {
		*hostData = runtime.HostDataDir("")
	}
	if strings.TrimSpace(*hostData) == "" {
		fmt.Fprintln(os.Stderr, "icode-sessiond: --host-data is required")
		os.Exit(2)
	}
	absHostData, err := filepath.Abs(*hostData)
	if err != nil {
		fmt.Fprintf(os.Stderr, "icode-sessiond: invalid host data: %v\n", err)
		os.Exit(2)
	}
	opts := sessiond.Options{
		HostDataDir: absHostData, RuntimeRoot: *runtimeRoot, SlotID: *slotID,
		Version: *version, IdleTimeout: *idleTimeout, SpoolMaxBytes: *spoolMax,
		ActivityRoot: *activityRoot, Logger: logger,
		ProtocolMin: *protocolMin, ProtocolMax: *protocolMax,
	}
	if *bridgeJSON != "" {
		var cfg bridgeConfig
		if err := json.Unmarshal([]byte(*bridgeJSON), &cfg); err != nil {
			fmt.Fprintf(os.Stderr, "icode-sessiond: invalid --bridge-json: %v\n", err)
			os.Exit(2)
		}
		opts.BridgeCommand = cfg.Command
		opts.BridgeEnv = cfg.Env
	}
	daemon, err := sessiond.New(opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "icode-sessiond: %v\n", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := daemon.Start(ctx); err != nil {
		logger.Error("sessiond exited", "error", err)
		os.Exit(1)
	}
}
