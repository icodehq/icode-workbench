package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/botcli"
	"github.com/icodehq/icode-workbench/server/internal/host"
	"github.com/icodehq/icode-workbench/server/internal/legacy"
	"github.com/icodehq/icode-workbench/server/internal/netproxy"
	"github.com/icodehq/icode-workbench/server/internal/storage"
	"github.com/icodehq/icode-workbench/server/internal/wslbridge"
)

var version = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	switch os.Args[1] {
	case "enroll":
		runEnroll(os.Args[2:])
	case "run":
		runAgent(os.Args[2:])
	case "migrate":
		runMigrate(os.Args[2:])
	case "storage-move":
		runStorageMove(os.Args[2:])
	case "wsl-bridge":
		runWSLBridge(os.Args[2:])
	case "wsl-list":
		runWSLList(os.Args[2:])
	case "bot-cli":
		os.Exit(botcli.Run(version, os.Args[2:], os.Getenv, os.Stdin, os.Stdout, os.Stderr))
	case "version", "--version", "-v":
		fmt.Println(version)
	case "help", "--help", "-h":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n", os.Args[1])
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprintf(os.Stderr, `usage: icodelet <command>

commands:
  enroll      redeem an enrollment token and write host.json
  run         connect to icode-api and serve host requests
  migrate     import the pre-rewrite profile database into this host
  storage-move migrate host data to a new directory (run by the supervisor)
  wsl-bridge  bridge a WSL guest host into icode-api (Windows)
  wsl-list    list installed WSL distributions (Windows)
  version     print the build version
`)
}

func runEnroll(args []string) {
	flags := flag.NewFlagSet("enroll", flag.ExitOnError)
	apiURL := flags.String("api", "", "icode-api URL (https://...)")
	token := flags.String("token", "", "one-time enrollment token")
	name := flags.String("name", "", "host display name")
	dataDir := flags.String("data-dir", "", "host data directory")
	caFile := flags.String("api-ca", "", "extra CA certificate PEM")
	insecure := flags.Bool("insecure-dev", false, "allow plaintext loopback API")
	_ = flags.Parse(args)
	if *apiURL == "" || *token == "" || *name == "" {
		fmt.Fprintln(os.Stderr, "enroll requires --api, --token, and --name")
		os.Exit(2)
	}
	if *dataDir == "" {
		dir, err := host.DefaultDataDir()
		if err != nil {
			fatal(err)
		}
		*dataDir = dir
	}
	identity, err := host.Enroll(context.Background(), host.EnrollOptions{
		APIURL: *apiURL, Token: *token, Name: *name, DataDir: *dataDir,
		CAFile: *caFile, Version: version, Insecure: *insecure,
	})
	if err != nil {
		fatal(err)
	}
	fmt.Printf("enrolled host %s in %s\n", identity.HostID, *dataDir)
}

func runAgent(args []string) {
	flags := flag.NewFlagSet("run", flag.ExitOnError)
	dataDir := flags.String("data-dir", "", "host data directory")
	worktreeRoot := flags.String("worktree-root", "", "managed worktree directory (default <data-dir>/worktrees)")
	locationFile := flags.String("location-file", "", "fixed host data location file (overrides data/worktree directories)")
	caFile := flags.String("api-ca", "", "extra CA certificate PEM")
	insecure := flags.Bool("insecure-dev", false, "allow plaintext loopback API")
	serveAddr := flags.String("serve", "", "serve a local bridge listener on this address")
	apiProxy := flags.String("api-proxy", "", "forward Bot CLI API traffic to this host:port (serve mode)")
	hostID := flags.String("host-id", "", "host ID for bridge serving")
	hostName := flags.String("host-name", "", "host display name for bridge serving")
	bridgeNode := flags.String("bridge-node", os.Getenv("ICODE_BRIDGE_NODE"), "Node executable for icode-bridge")
	bridgeScript := flags.String("bridge-script", os.Getenv("ICODE_BRIDGE_SCRIPT"), "icode-bridge entry script")
	_ = flags.Parse(args)
	chatBridgeCommand := bridgeCommand(*bridgeNode, *bridgeScript)
	chatBridgeEnv := bridgeEnvironment()
	if *dataDir == "" {
		dir, err := host.DefaultDataDir()
		if err != nil {
			fatal(err)
		}
		*dataDir = dir
	}
	if *worktreeRoot == "" {
		*worktreeRoot = storage.DefaultWorktreeRoot(*dataDir)
	}
	if *locationFile != "" {
		if err := storage.Recover(*locationFile); err != nil {
			fatal(fmt.Errorf("storage recovery: %w", err))
		}
		location, err := storage.ResolveLocation(*dataDir, *worktreeRoot, *locationFile)
		if err != nil {
			fatal(err)
		}
		*dataDir = location.DataDir
		*worktreeRoot = location.WorktreeRoot
	}
	if _, err := os.Stat(*dataDir); err != nil {
		fatal(fmt.Errorf("host data directory %s is unavailable: %w", *dataDir, err))
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if *serveAddr != "" {
		if *hostID == "" {
			fatal(fmt.Errorf("--host-id is required with --serve"))
		}
		secret, _ := bufio.NewReader(os.Stdin).ReadString('\n')
		secret = strings.TrimSpace(secret)
		if secret == "" {
			fatal(fmt.Errorf("bridge secret is required on stdin"))
		}
		apiURL := "https://127.0.0.1"
		if proxyTarget := strings.TrimSpace(*apiProxy); proxyTarget != "" {
			proxyLn, err := netproxy.Forward(ctx, "127.0.0.1:0", proxyTarget)
			if err != nil {
				fatal(fmt.Errorf("start bot API proxy: %w", err))
			}
			defer proxyLn.Close()
			apiURL = "https://" + proxyLn.Addr().String()
			logger.Info("bot API proxy listening", "addr", proxyLn.Addr().String(), "target", proxyTarget)
		}
		identity := host.Identity{
			APIURL:     apiURL,
			HostID:     *hostID,
			HostToken:  "bridge",
			Name:       *hostName,
			EnrolledAt: time.Now().UTC(),
		}
		agent, err := host.New(host.Options{
			DataDir: *dataDir, WorktreeRoot: *worktreeRoot, LocationFile: *locationFile,
			Version: version, Logger: logger, Identity: identity,
			CAFile: *caFile, BridgeCommand: chatBridgeCommand, BridgeEnv: chatBridgeEnv,
		})
		if err != nil {
			fatal(err)
		}
		defer agent.Close()
		ln, err := net.Listen("tcp", *serveAddr)
		if err != nil {
			fatal(err)
		}
		defer ln.Close()
		port := 0
		if tcp, ok := ln.Addr().(*net.TCPAddr); ok {
			port = tcp.Port
		}
		fmt.Printf("READY %d\n", port)
		if err := agent.ServeListener(ctx, ln, secret); err != nil && ctx.Err() == nil {
			fatal(err)
		}
		return
	}

	agent, err := host.New(host.Options{
		DataDir: *dataDir, WorktreeRoot: *worktreeRoot, LocationFile: *locationFile,
		Version: version, Logger: logger,
		CAFile: *caFile, Insecure: *insecure,
		BridgeCommand: chatBridgeCommand, BridgeEnv: chatBridgeEnv,
	})
	if err != nil {
		fatal(err)
	}
	defer agent.Close()
	if err := agent.Run(ctx); err != nil && ctx.Err() == nil {
		fatal(err)
	}
}

func runMigrate(args []string) {
	flags := flag.NewFlagSet("migrate", flag.ExitOnError)
	legacyDB := flags.String("legacy-db", "", "pre-rewrite icode.sqlite path")
	dataDir := flags.String("data-dir", "", "host data directory")
	hostKind := flags.String("host-kind", legacy.HostLocal, "legacy host kind: local or wsl")
	distro := flags.String("distro", "", "WSL distro name for host-kind=wsl")
	_ = flags.Parse(args)
	if *legacyDB == "" {
		fmt.Fprintln(os.Stderr, "migrate requires --legacy-db")
		os.Exit(2)
	}
	if *dataDir == "" {
		dir, err := host.DefaultDataDir()
		if err != nil {
			fatal(err)
		}
		*dataDir = dir
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	report, err := legacy.Migrate(context.Background(), legacy.Options{
		LegacyDB: *legacyDB, DataDir: *dataDir,
		HostKind: *hostKind, Distro: *distro, Logger: logger,
	})
	if err != nil {
		fatal(err)
	}
	if report.AlreadyMigrated {
		fmt.Println("legacy host data already migrated")
		return
	}
	fmt.Printf("migrated repositories=%d worktrees=%d sessions=%d skipped=%d\n",
		report.Repositories, report.Worktrees, report.Sessions, report.Skipped)
}

func runStorageMove(args []string) {
	flags := flag.NewFlagSet("storage-move", flag.ExitOnError)
	pendingFile := flags.String("pending-file", "", "pending move file written by the host")
	_ = flags.Parse(args)
	if *pendingFile == "" {
		fmt.Fprintln(os.Stderr, "storage-move requires --pending-file")
		os.Exit(2)
	}
	pending, err := storage.LoadPending(*pendingFile)
	if err != nil {
		fatal(fmt.Errorf("load pending move: %w", err))
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := storage.Recover(pending.LocationFile); err != nil {
		fatal(fmt.Errorf("recover previous move: %w", err))
	}
	report := func(progress storage.Progress) {
		message := progress.Phase
		if progress.Current != "" {
			message += " " + progress.Current
		}
		fmt.Fprintf(os.Stderr, "storage-move: %s\n", message)
	}
	result, err := storage.Move(ctx, storage.MoveOptions{
		From: pending.From, To: pending.To,
		LocationFile: pending.LocationFile, PendingFile: *pendingFile,
		Report: report,
	})
	if err != nil {
		fatal(fmt.Errorf("storage move: %w", err))
	}
	fmt.Printf("moved host data to %s (worktrees=%d bytes=%d)\n",
		result.DataDir, result.MovedWorktrees, result.Bytes)
}

func runWSLBridge(args []string) {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := wslbridge.Run(ctx, args, version); err != nil && ctx.Err() == nil {
		fatal(err)
	}
}

func runWSLList(args []string) {
	flags := flag.NewFlagSet("wsl-list", flag.ContinueOnError)
	jsonOut := flags.Bool("json", false, "print JSON")
	if err := flags.Parse(args); err != nil {
		os.Exit(2)
	}
	distros, err := wslbridge.List(context.Background())
	if err != nil {
		fatal(err)
	}
	if *jsonOut {
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(map[string]any{"distros": distros}); err != nil {
			fatal(err)
		}
		return
	}
	for _, distro := range distros {
		fmt.Println(distro.Name)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "icodelet:", err)
	os.Exit(1)
}

// bridgeEnvironment reads extra KEY=VALUE pairs for the bridge child from
// ICODE_BRIDGE_ENV. It keeps Electron's run-as-node switch off the host's own
// environment, where terminal sessions would inherit it.
func bridgeEnvironment() []string {
	raw := strings.TrimSpace(os.Getenv("ICODE_BRIDGE_ENV"))
	if raw == "" {
		return nil
	}
	var values map[string]string
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		return nil
	}
	env := make([]string, 0, len(values))
	for key, value := range values {
		if key != "" {
			env = append(env, key+"="+value)
		}
	}
	return env
}

func bridgeCommand(node, script string) []string {
	if script == "" {
		return nil
	}
	if node == "" {
		node = "node"
	}
	return []string{node, script}
}
