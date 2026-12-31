package api

import (
	"context"
	"crypto/tls"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/lockfile"
)

// Options configures the central API server.
type Options struct {
	DataDir        string
	ContextPath    string
	AdminToken     string
	MasterKey      []byte
	Now            func() time.Time
	Logger         *slog.Logger
	TicketTTL      time.Duration
	CookieSecure   bool
	SessionTTL     time.Duration
	SessionIdleTTL time.Duration
	// MobileListen enables the optional companion listener when set (for example
	// "0.0.0.0:6768"). It stays stopped until enabled through the admin API or
	// restored from saved preferences on StartMobile.
	MobileListen string
	MobileTLS    *tls.Config
	// DispatchPollInterval controls how often Bot workers are reconciled and
	// pending reports are delivered. Zero uses one second.
	DispatchPollInterval time.Duration
	// DispatchAutoCleanInterval controls how often settled worker-created
	// worktrees are considered for automatic cleanup. Zero uses 30 minutes.
	DispatchAutoCleanInterval time.Duration
	// GroupPollInterval controls how often group rooms deliver and poll member
	// turns. Zero uses 500ms.
	GroupPollInterval time.Duration
	// APIVersion is the build version reported by /v1/meta.
	APIVersion string
	// ArchitectureMinVersion is the first continuity-architecture release.
	ArchitectureMinVersion string
	// UpdateStateFile is the manager-persisted forced-update policy. Empty
	// disables the restriction gate (useful for unit tests).
	UpdateStateFile string
	// ContinuityFile points at the runtime manager's continuity.json used for
	// the one-time first-boot summary. Empty disables continuity endpoints.
	ContinuityFile string
}

// Server is the icode-api control plane.
type Server struct {
	opts            Options
	store           *store
	keyring         *keyring
	adminToken      string
	adminPath       string
	hosts           *hostRegistry
	providers       *providerStore
	tickets         *ticketStore
	auth            *authStore
	passworder      *passwordHasher
	limiter         *loginLimiter
	htmlPreviews    *htmlPreviewGrantStore
	mobile          *mobileGateway
	dispatches      *botDispatchService
	groups          *botGroupService
	lock            *lockfile.Lock
	updateStateFile string
	logger          *slog.Logger
	mux             *http.ServeMux
	contextPath     string
}

// New opens the central store, loads or creates the master key and admin
// token, and takes the process lock. Call Close when done.
func New(opts Options) (*Server, error) {
	if !filepath.IsAbs(opts.DataDir) {
		return nil, fmt.Errorf("api: DataDir must be absolute")
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	contextPath, err := NormalizeContextPath(opts.ContextPath)
	if err != nil {
		return nil, err
	}
	dataDir := filepath.Clean(opts.DataDir)
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	lock, err := lockfile.Acquire(filepath.Join(dataDir, "api.lock"))
	if err != nil {
		return nil, err
	}
	closeLock := func() { _ = lock.Close() }

	st, err := openStore(filepath.Join(dataDir, "api.db"))
	if err != nil {
		closeLock()
		return nil, err
	}
	closeAll := func() {
		_ = st.Close()
		closeLock()
	}
	keyring, err := loadOrCreateKeyring(context.Background(), st, dataDir, opts.MasterKey)
	if err != nil {
		closeAll()
		return nil, err
	}
	adminToken, adminPath, err := loadOrCreateAdminToken(dataDir, opts.AdminToken)
	if err != nil {
		closeAll()
		return nil, err
	}
	if opts.APIVersion == "" {
		opts.APIVersion = "dev"
	}
	if opts.ArchitectureMinVersion == "" {
		opts.ArchitectureMinVersion = "0.105.0"
	}
	updateStateFile := opts.UpdateStateFile
	if updateStateFile == "" {
		updateStateFile = os.Getenv("ICODE_UPDATE_STATE_FILE")
	}
	s := &Server{
		opts: opts, store: st, keyring: keyring, adminToken: adminToken,
		adminPath: adminPath, logger: opts.Logger, mux: http.NewServeMux(),
		contextPath: contextPath, updateStateFile: updateStateFile,
	}
	s.hosts = newHostRegistry(st, opts.Now)
	s.providers = newProviderStore(st, keyring, opts.Now)
	s.tickets = newTicketStore(opts.Now, opts.TicketTTL)
	s.auth = newAuthStore(st, opts.Now)
	s.passworder = newPasswordHasher()
	s.limiter = newLoginLimiter(opts.Now)
	s.htmlPreviews = newHTMLPreviewGrantStore(opts.Now)
	s.mobile = newMobileGateway(s, opts.MobileListen, opts.MobileTLS, opts.Now)
	s.dispatches = newBotDispatchService(s, opts.DispatchPollInterval)
	s.groups = newBotGroupService(s, opts.GroupPollInterval)
	s.lock = lock
	s.routes()
	s.dispatches.Start()
	s.groups.Start()
	return s, nil
}

// Handler returns the HTTP handler. A configured context path mounts the
// API below that prefix; the root redirects to it.
func (s *Server) Handler() http.Handler {
	if s.contextPath == "" {
		return s.requestLogMiddleware(s.updatePolicyMiddleware(s.mux))
	}
	prefix := s.contextPath + "/"
	root := http.NewServeMux()
	root.Handle(prefix, http.StripPrefix(s.contextPath, s.mux))
	root.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, prefix, http.StatusFound)
	})
	return s.requestLogMiddleware(s.updatePolicyMiddleware(root))
}

// NormalizeContextPath accepts "", "/", or an absolute path such as "/icode".
// The returned value has no trailing slash and is empty for the root.
func NormalizeContextPath(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || trimmed == "/" {
		return "", nil
	}
	if !strings.HasPrefix(trimmed, "/") {
		trimmed = "/" + trimmed
	}
	if len(trimmed) > 128 {
		return "", fmt.Errorf("api: context path is too long")
	}
	if strings.ContainsAny(trimmed, "?#\\\x00\r\n") || strings.Contains(trimmed, "//") || strings.Contains(trimmed, "..") {
		return "", fmt.Errorf("api: invalid context path %q", value)
	}
	cleaned := path.Clean(trimmed)
	if cleaned != strings.TrimRight(trimmed, "/") {
		return "", fmt.Errorf("api: invalid context path %q", value)
	}
	if cleaned == "/v1" || strings.HasPrefix(cleaned, "/v1/") {
		return "", fmt.Errorf("api: context path must not overlap /v1")
	}
	return cleaned, nil
}

// CreateEnrollmentToken creates a one-time host enrollment token. It is used
// by the deployment bootstrap command before the API starts.
func (s *Server) CreateEnrollmentToken(label string, ttl time.Duration) (string, error) {
	_, raw, err := s.hosts.CreateEnrollmentToken(context.Background(), label, ttl)
	return raw, err
}

// AdminTokenPath is where the generated admin token lives.
func (s *Server) AdminTokenPath() string { return s.adminPath }

// AdminToken returns the in-memory admin token. Never log it.
func (s *Server) AdminToken() string { return s.adminToken }

// Close closes host connections, the database, and the process lock.
func (s *Server) Close() error {
	if s.groups != nil {
		s.groups.Stop()
	}
	if s.dispatches != nil {
		s.dispatches.Stop()
	}
	if s.mobile != nil {
		s.mobile.Close()
	}
	if s.hosts != nil {
		s.hosts.Close()
	}
	var err error
	if s.store != nil {
		err = s.store.Close()
	}
	if s.lock != nil {
		if lockErr := s.lock.Close(); err == nil {
			err = lockErr
		}
	}
	return err
}

func loadOrCreateAdminToken(dataDir, provided string) (string, string, error) {
	path := filepath.Join(dataDir, "admin.token")
	if provided != "" {
		return provided, path, nil
	}
	info, err := os.Lstat(path)
	if err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return "", "", fmt.Errorf("api: %s must be a regular file", path)
		}
		if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
			return "", "", fmt.Errorf("api: %s must not be group/other accessible", path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return "", "", err
		}
		token := strings.TrimSpace(string(data))
		if token == "" {
			return "", "", fmt.Errorf("api: %s is empty", path)
		}
		return token, path, nil
	}
	if !os.IsNotExist(err) {
		return "", "", err
	}
	token := "admin_" + randomHex(32)
	if err := writeSecretFile(path, []byte(token)); err != nil {
		return "", "", err
	}
	return token, path, nil
}

func writeSecretFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
