package main

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/api"
	"github.com/icodehq/icode-workbench/server/internal/localcert"
)

var version = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	switch os.Args[1] {
	case "run":
		runAPI(os.Args[2:])
	case "local-cert":
		runLocalCert(os.Args[2:])
	case "enrollment-token":
		runEnrollmentToken(os.Args[2:])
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
	fmt.Fprintf(os.Stderr, `usage: icode-api <command>

commands:
  run               start the control plane
  local-cert        create or reuse the loopback TLS CA and server certificate
  enrollment-token  mint a one-time host enrollment token (API must be stopped)
  version           print the build version
`)
}

func runAPI(args []string) {
	flags := flag.NewFlagSet("run", flag.ExitOnError)
	dataDir := flags.String("data-dir", "", "API data directory")
	listen := flags.String("listen", "127.0.0.1:8787", "HTTP listen address")
	contextPath := flags.String("context-path", os.Getenv("ICODE_CONTEXT_PATH"), "serve the API below this URL prefix")
	tlsCert := flags.String("tls-cert", "", "TLS certificate PEM")
	tlsKey := flags.String("tls-key", "", "TLS private key PEM")
	mobileListen := flags.String("mobile-listen", "0.0.0.0:6768", "mobile companion listen address (empty disables)")
	masterKeyFile := flags.String("master-key-file", "", "master key file (default <data>/master.key)")
	updateStateFile := flags.String("update-state-file", "", "manager-persisted forced update policy file")
	continuityFile := flags.String("continuity-file", "", "runtime continuity marker file")
	insecure := flags.Bool("insecure-dev", false, "allow plaintext loopback HTTP")
	cookieSecure := flags.Bool("cookie-secure", false, "mark auth cookies Secure (use behind a TLS proxy)")
	_ = flags.Parse(args)

	if *dataDir == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			fatal(err)
		}
		*dataDir = filepath.Join(dir, "iCode")
	}
	if (*tlsCert == "") != (*tlsKey == "") {
		fatal(fmt.Errorf("--tls-cert and --tls-key must be provided together"))
	}
	if *tlsCert == "" {
		if !*insecure {
			fatal(fmt.Errorf("TLS is required unless --insecure-dev is set"))
		}
		if err := requireLoopback(*listen); err != nil {
			fatal(err)
		}
	}

	masterKey, err := loadMasterKey(*masterKeyFile)
	if err != nil {
		fatal(err)
	}
	var mobileTLS *tls.Config
	if *tlsCert != "" {
		certificate, err := tls.LoadX509KeyPair(*tlsCert, *tlsKey)
		if err != nil {
			fatal(err)
		}
		mobileTLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{certificate}}
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	app, err := api.New(api.Options{
		DataDir: *dataDir, MasterKey: masterKey, Logger: logger,
		ContextPath:     *contextPath,
		CookieSecure:    *cookieSecure || *tlsCert != "",
		MobileListen:    *mobileListen,
		MobileTLS:       mobileTLS,
		APIVersion:      version,
		UpdateStateFile: *updateStateFile,
		ContinuityFile:  *continuityFile,
	})
	if err != nil {
		fatal(err)
	}
	defer app.Close()
	if err := app.StartMobile(context.Background()); err != nil {
		logger.Warn("mobile listener not started", "error", err)
	}
	logger.Info("icode-api listening", "addr", *listen, "contextPath", *contextPath, "adminToken", app.AdminTokenPath())

	server := &http.Server{
		Addr:              *listen,
		Handler:           app.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()
	if *tlsCert != "" {
		err = server.ListenAndServeTLS(*tlsCert, *tlsKey)
	} else {
		err = server.ListenAndServe()
	}
	if err != nil && err != http.ErrServerClosed {
		fatal(err)
	}
}

func runLocalCert(args []string) {
	flags := flag.NewFlagSet("local-cert", flag.ExitOnError)
	dir := flags.String("dir", "", "certificate directory")
	_ = flags.Parse(args)
	if *dir == "" {
		fatal(fmt.Errorf("--dir is required"))
	}
	if _, err := localcert.Ensure(*dir); err != nil {
		fatal(err)
	}
	fmt.Println("local certificates ready")
}

func runEnrollmentToken(args []string) {
	flags := flag.NewFlagSet("enrollment-token", flag.ExitOnError)
	dataDir := flags.String("data-dir", "", "API data directory")
	ttl := flags.Duration("ttl", 15*time.Minute, "token lifetime")
	label := flags.String("label", "deployment bootstrap", "token label")
	_ = flags.Parse(args)
	if *dataDir == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			fatal(err)
		}
		*dataDir = filepath.Join(dir, "iCode")
	}
	app, err := api.New(api.Options{DataDir: *dataDir})
	if err != nil {
		fatal(err)
	}
	token, err := app.CreateEnrollmentToken(*label, *ttl)
	closeErr := app.Close()
	if err != nil {
		fatal(err)
	}
	if closeErr != nil {
		fatal(closeErr)
	}
	fmt.Println(token)
}

func loadMasterKey(path string) ([]byte, error) {
	if env := os.Getenv("ICODE_MASTER_KEY"); env != "" {
		if path != "" {
			return nil, fmt.Errorf("use either ICODE_MASTER_KEY or --master-key-file, not both")
		}
		key, err := base64.StdEncoding.DecodeString(env)
		if err != nil {
			return nil, fmt.Errorf("ICODE_MASTER_KEY must be base64")
		}
		if len(key) != 32 {
			return nil, fmt.Errorf("ICODE_MASTER_KEY must decode to 32 bytes")
		}
		return key, nil
	}
	if path == "" {
		return nil, nil
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("master key file must be a regular file")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("master key file must not be group/other accessible")
	}
	key, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, fmt.Errorf("master key file must contain exactly 32 bytes")
	}
	return key, nil
}

func requireLoopback(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("invalid listen address: %w", err)
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		return fmt.Errorf("plaintext HTTP must bind a loopback address")
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("plaintext HTTP must bind a loopback address")
	}
	return nil
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "icode-api:", err)
	os.Exit(1)
}
