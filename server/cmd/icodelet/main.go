package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/icodehq/icode-workbench/server/internal/host"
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
  enroll   redeem an enrollment token and write host.json
  run      connect to icode-api and serve host requests
  version  print the build version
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
	caFile := flags.String("api-ca", "", "extra CA certificate PEM")
	insecure := flags.Bool("insecure-dev", false, "allow plaintext loopback API")
	_ = flags.Parse(args)
	if *dataDir == "" {
		dir, err := host.DefaultDataDir()
		if err != nil {
			fatal(err)
		}
		*dataDir = dir
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	agent, err := host.New(host.Options{
		DataDir: *dataDir, Version: version, Logger: logger,
		CAFile: *caFile, Insecure: *insecure,
	})
	if err != nil {
		fatal(err)
	}
	defer agent.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := agent.Run(ctx); err != nil && ctx.Err() == nil {
		fatal(err)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "icodelet:", err)
	os.Exit(1)
}
