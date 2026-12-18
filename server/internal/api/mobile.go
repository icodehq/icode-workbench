package api

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	qrcode "github.com/skip2/go-qrcode"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	mobileEnabledMetaKey  = "mobile_enabled"
	mobileInstanceMetaKey = "mobile_instance_id"
	mobilePairingTTL      = 2 * time.Minute
	mobilePairProofPrefix = "icode-pair-v1:"
)

type mobileDeviceContextKey struct{}

// MobileEndpoint is a reachable base URL for the mobile gateway.
type MobileEndpoint struct {
	Name    string `json:"name"`
	Address string `json:"address"`
	URL     string `json:"url"`
}

// MobileDeviceInfo is the admin-facing view of a paired device.
type MobileDeviceInfo struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Platform   string     `json:"platform"`
	AppVersion string     `json:"appVersion"`
	PublicKey  string     `json:"publicKey"`
	CreatedAt  time.Time  `json:"createdAt"`
	LastSeenAt *time.Time `json:"lastSeenAt"`
	RevokedAt  *time.Time `json:"revokedAt"`
	Revoked    bool       `json:"revoked"`
}

// MobileStatus is the desktop Settings → Mobile snapshot.
type MobileStatus struct {
	Enabled     bool               `json:"enabled"`
	Name        string             `json:"name"`
	Listening   bool               `json:"listening"`
	Address     string             `json:"address,omitempty"`
	Port        int                `json:"port,omitempty"`
	InstanceID  string             `json:"instanceId"`
	Fingerprint string             `json:"fingerprint,omitempty"`
	Endpoints   []MobileEndpoint   `json:"endpoints"`
	Error       string             `json:"error,omitempty"`
	Devices     []MobileDeviceInfo `json:"devices"`
}

// MobilePairing is one short-lived QR pairing offer.
type MobilePairing struct {
	Payload     string           `json:"payload"`
	QRDataURL   string           `json:"qrDataUrl"`
	ExpiresAt   time.Time        `json:"expiresAt"`
	Endpoints   []MobileEndpoint `json:"endpoints"`
	Fingerprint string           `json:"fingerprint"`
}

type mobilePairingPayload struct {
	Version     int      `json:"v"`
	InstanceID  string   `json:"id"`
	Name        string   `json:"n"`
	Endpoints   []string `json:"s"`
	Ticket      string   `json:"t"`
	ExpiresAt   int64    `json:"exp"`
	Fingerprint string   `json:"fp"`
	APIVersion  int      `json:"api"`
}

type mobilePairingTicket struct {
	ticket    string
	expiresAt time.Time
}

type mobileGateway struct {
	s           *Server
	listenAddr  string
	tlsConfig   *tls.Config
	fingerprint string
	now         func() time.Time

	mu       sync.Mutex
	listener net.Listener
	server   *http.Server
	address  string
	port     int
	lastErr  string
	pairing  *mobilePairingTicket
	closed   bool

	instanceMu sync.Mutex
}

func newMobileGateway(s *Server, listenAddr string, tlsConfig *tls.Config, now func() time.Time) *mobileGateway {
	if now == nil {
		now = time.Now
	}
	g := &mobileGateway{s: s, listenAddr: strings.TrimSpace(listenAddr), tlsConfig: tlsConfig, now: now}
	if tlsConfig != nil && len(tlsConfig.Certificates) > 0 && len(tlsConfig.Certificates[0].Certificate) > 0 {
		sum := sha256.Sum256(tlsConfig.Certificates[0].Certificate[0])
		g.fingerprint = "sha256:" + hex.EncodeToString(sum[:])
	}
	return g
}

func (g *mobileGateway) Enable() error {
	if g.listenAddr == "" {
		return errors.New("mobile listen address is not configured")
	}
	if g.tlsConfig == nil {
		return errors.New("mobile access requires TLS")
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return errors.New("mobile gateway is closed")
	}
	if g.listener != nil {
		return nil
	}
	ln, err := net.Listen("tcp", g.listenAddr)
	if err != nil {
		g.lastErr = err.Error()
		return fmt.Errorf("mobile listen on %s: %w", g.listenAddr, err)
	}
	tlsListener := tls.NewListener(ln, g.tlsConfig)
	g.listener = tlsListener
	g.address = ln.Addr().String()
	if tcp, ok := ln.Addr().(*net.TCPAddr); ok {
		g.port = tcp.Port
	}
	handler := g.handler()
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	g.server = server
	g.lastErr = ""
	go func() {
		err := server.Serve(tlsListener)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			g.mu.Lock()
			if g.server == server {
				g.lastErr = err.Error()
			}
			g.mu.Unlock()
		}
	}()
	return nil
}

func (g *mobileGateway) Disable() {
	g.mu.Lock()
	server := g.server
	listener := g.listener
	g.server = nil
	g.listener = nil
	g.address = ""
	g.port = 0
	g.pairing = nil
	g.lastErr = ""
	g.mu.Unlock()
	if listener != nil {
		_ = listener.Close()
	}
	if server != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = server.Shutdown(ctx)
		cancel()
	}
}

// Close stops the listener and marks the gateway unavailable.
func (g *mobileGateway) Close() {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.closed = true
	g.mu.Unlock()
	g.Disable()
}

func (g *mobileGateway) listening() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.listener != nil
}

func (g *mobileGateway) snapshot() (address string, port int, lastErr string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.address, g.port, g.lastErr
}

func (g *mobileGateway) endpoints() []MobileEndpoint {
	g.mu.Lock()
	port := g.port
	listenHost, _, err := net.SplitHostPort(g.listenAddr)
	g.mu.Unlock()
	if port == 0 {
		return nil
	}
	if err != nil {
		return nil
	}
	var out []MobileEndpoint
	seen := make(map[string]struct{})
	add := func(name, host string) {
		address := net.JoinHostPort(host, strconv.Itoa(port))
		url := "https://" + address
		if _, ok := seen[url]; ok {
			return
		}
		seen[url] = struct{}{}
		out = append(out, MobileEndpoint{Name: name, Address: address, URL: url})
	}
	if listenHost != "" && listenHost != "0.0.0.0" && listenHost != "::" {
		if listenHost == "localhost" {
			add("Loopback", "127.0.0.1")
		} else if ip := net.ParseIP(listenHost); ip != nil {
			name := "Local"
			if ip.IsLoopback() {
				name = "Loopback"
			}
			add(name, ip.String())
		}
		return out
	}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			var ip net.IP
			switch value := addr.(type) {
			case *net.IPNet:
				ip = value.IP
			case *net.IPAddr:
				ip = value.IP
			}
			if ip == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
				continue
			}
			if ip4 := ip.To4(); ip4 != nil {
				// Ignore common virtual adapter noise when a real LAN address exists,
				// but keep everything reachable first; the mobile app tries them in order.
				add(iface.Name, ip4.String())
			}
		}
	}
	if len(out) == 0 {
		add("Loopback", "127.0.0.1")
	}
	return out
}

func (g *mobileGateway) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /m/health", g.s.handleHealth)
	mux.HandleFunc("POST /m/pair/claim", g.s.handleMobilePairClaim)
	mux.HandleFunc("GET /m/v1/health", g.s.handleHealth)
	mux.HandleFunc("GET /m/v1/me", g.s.mobileUser(g.s.handleMobileMe))
	mux.HandleFunc("GET /m/v1/shell", g.s.mobileUser(g.s.handleMobileShell))

	// Session routes needed by the mobile client. Admin routes are never mounted.
	mux.HandleFunc("GET /m/v1/hosts", g.s.mobileUser(g.s.handleHosts))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}", g.s.mobileUser(g.s.handleHost))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/overview", g.s.mobileUser(g.s.handleOverview))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/repos", g.s.mobileUser(g.s.handleRepos))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/repos/{repoId}/branches", g.s.mobileUser(g.s.handleBranches))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/repos/{repoId}/worktrees", g.s.mobileUser(g.s.handleWorktrees))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}", g.s.mobileUser(g.s.handleWorktreeGet))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions", g.s.mobileUser(g.s.handleSessions))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}", g.s.mobileUser(g.s.handleSessionGet))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/read", g.s.mobileUser(g.s.handleSessionRead))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/acknowledge", g.s.mobileUser(g.s.handleSessionAcknowledge))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/chat/history", g.s.mobileUser(g.s.handleSessionChatHistory))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/chat/subagents/{agentId}/history", g.s.mobileUser(g.s.handleSessionChatSubagentHistory))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/commands", g.s.mobileUser(g.s.handleSessionCommands))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/prompt", g.s.mobileUser(g.s.handleSessionPrompt))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/queue", g.s.mobileUser(g.s.handleSessionQueueList))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/queue", g.s.mobileUser(g.s.handleSessionQueue))
	mux.HandleFunc("PATCH /m/v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}", g.s.mobileUser(g.s.handleSessionQueuedUpdate))
	mux.HandleFunc("DELETE /m/v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}", g.s.mobileUser(g.s.handleSessionQueuedDelete))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}/steer", g.s.mobileUser(g.s.handleSessionSteerQueued))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}/send", g.s.mobileUser(g.s.handleSessionQueuedSend))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/queue/resume", g.s.mobileUser(g.s.handleSessionQueueResume))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/steer", g.s.mobileUser(g.s.handleSessionSteer))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/turns/{turnId}/cancel", g.s.mobileUser(g.s.handleSessionCancelTurn))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/permissions", g.s.mobileUser(g.s.handleSessionRespondPermission))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/questions", g.s.mobileUser(g.s.handleSessionRespondQuestion))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/background-tasks/stop", g.s.mobileUser(g.s.handleSessionStopBackgroundTask))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/attachments", g.s.mobileUser(g.s.handleSessionAttachmentsList))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/sessions/{sessionId}/attachments", g.s.mobileUser(g.s.handleSessionAttachmentUpload))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/attachments/{attachmentId}/preview", g.s.mobileUser(g.s.handleSessionAttachmentPreview))
	mux.HandleFunc("DELETE /m/v1/hosts/{hostId}/sessions/{sessionId}/attachments/{attachmentId}", g.s.mobileUser(g.s.handleSessionAttachmentDelete))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/harnesses", g.s.mobileUser(g.s.handleHarnesses))

	// Read-only workbench data for the host-delivered mobile web shell.
	// Write routes are intentionally never mounted on the mobile listener.
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}/files", g.s.mobileUser(g.s.handleFileList))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}/file-index", g.s.mobileUser(g.s.handleFileIndex))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}/file", g.s.mobileUser(g.s.handleFileRead))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}/file/preview", g.s.mobileUser(g.s.handleFilePreview))
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}/file/media", g.s.mobileUser(g.s.handleFileMedia))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/worktrees/{worktreeId}/files/search", g.s.mobileUser(g.s.handleFileSearch))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/worktrees/{worktreeId}/git/status", g.s.mobileUser(g.s.handleGitStatus))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/worktrees/{worktreeId}/git/diff", g.s.mobileUser(g.s.handleGitDiff))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/worktrees/{worktreeId}/git/log", g.s.mobileUser(g.s.handleGitLog))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/worktrees/{worktreeId}/git/fileAtRevision", g.s.mobileUser(g.s.handleGitFileAtRevision))
	mux.HandleFunc("POST /m/v1/hosts/{hostId}/worktrees/{worktreeId}/git/blame", g.s.mobileUser(g.s.handleGitBlame))

	mux.HandleFunc("POST /m/v1/ws-tickets", g.s.mobileUser(g.s.handleWSTicket))

	mux.HandleFunc("GET /m/v1/hosts/{hostId}/events", g.s.handleEventsWS)
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/repo-operations/ws", g.s.handleRepoOperationsWS)
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/worktrees/{worktreeId}/files/watch", g.s.handleFilesWatchWS)
	mux.HandleFunc("GET /m/v1/hosts/{hostId}/sessions/{sessionId}/terminal", g.s.handleTerminalWS)

	mux.HandleFunc("/m/", g.s.handleAPINotFound)
	return mux
}

func (g *mobileGateway) setPairing(ticket string, expiresAt time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.pairing = &mobilePairingTicket{ticket: ticket, expiresAt: expiresAt}
}

func (g *mobileGateway) consumePairing(ticket string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	pairing := g.pairing
	if pairing == nil {
		return false
	}
	if !g.now().Before(pairing.expiresAt) {
		g.pairing = nil
		return false
	}
	if subtle.ConstantTimeCompare([]byte(pairing.ticket), []byte(ticket)) != 1 {
		return false
	}
	g.pairing = nil
	return true
}

func (g *mobileGateway) instanceID(ctx context.Context) (string, error) {
	g.instanceMu.Lock()
	defer g.instanceMu.Unlock()
	value, ok, err := g.s.store.meta(ctx, mobileInstanceMetaKey)
	if err != nil {
		return "", err
	}
	if ok && len(value) > 0 {
		return string(value), nil
	}
	id := "ins_" + randomHex(8)
	if err := g.s.store.setMeta(ctx, mobileInstanceMetaKey, []byte(id)); err != nil {
		return "", err
	}
	return id, nil
}

func (s *Server) mobileEnabled(ctx context.Context) (bool, error) {
	value, ok, err := s.store.meta(ctx, mobileEnabledMetaKey)
	if err != nil {
		return false, err
	}
	return ok && string(value) == "1", nil
}

func (s *Server) setMobileEnabled(ctx context.Context, enabled bool) error {
	value := []byte("0")
	if enabled {
		value = []byte("1")
	}
	return s.store.setMeta(ctx, mobileEnabledMetaKey, value)
}

// StartMobile starts the mobile listener if it was enabled previously.
func (s *Server) StartMobile(ctx context.Context) error {
	if s.mobile == nil {
		return nil
	}
	enabled, err := s.mobileEnabled(ctx)
	if err != nil {
		return err
	}
	if !enabled {
		return nil
	}
	return s.mobile.Enable()
}

func mobileServerName() string {
	name, err := os.Hostname()
	if err != nil || strings.TrimSpace(name) == "" {
		return "iCode"
	}
	return strings.TrimSpace(name)
}

func (s *Server) mobileDeviceInfo(device MobileDevice) MobileDeviceInfo {
	info := MobileDeviceInfo{
		ID:         device.ID,
		Name:       device.Name,
		Platform:   device.Platform,
		AppVersion: device.AppVersion,
		PublicKey:  base64.StdEncoding.EncodeToString(device.PublicKey),
		CreatedAt:  time.UnixMilli(device.CreatedAt),
		Revoked:    device.RevokedAt != nil,
	}
	if device.LastSeenAt != nil {
		value := time.UnixMilli(*device.LastSeenAt)
		info.LastSeenAt = &value
	}
	if device.RevokedAt != nil {
		value := time.UnixMilli(*device.RevokedAt)
		info.RevokedAt = &value
	}
	return info
}

func (s *Server) mobileStatus(ctx context.Context) (MobileStatus, error) {
	status := MobileStatus{Name: mobileServerName(), Endpoints: []MobileEndpoint{}, Devices: []MobileDeviceInfo{}}
	if s.mobile != nil {
		status.Fingerprint = s.mobile.fingerprint
		instanceID, err := s.mobile.instanceID(ctx)
		if err != nil {
			return MobileStatus{}, err
		}
		status.InstanceID = instanceID
		address, port, lastErr := s.mobile.snapshot()
		status.Address = address
		status.Port = port
		status.Listening = s.mobile.listening()
		status.Error = lastErr
		if status.Listening {
			status.Endpoints = s.mobile.endpoints()
		}
	}
	enabled, err := s.mobileEnabled(ctx)
	if err != nil {
		return MobileStatus{}, err
	}
	status.Enabled = enabled
	devices, err := s.store.listMobileDevices(ctx)
	if err != nil {
		return MobileStatus{}, err
	}
	for _, device := range devices {
		status.Devices = append(status.Devices, s.mobileDeviceInfo(device))
	}
	return status, nil
}

func (s *Server) writeMobileStatus(w http.ResponseWriter, r *http.Request) {
	status, err := s.mobileStatus(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleMobileStatus(w http.ResponseWriter, r *http.Request) {
	s.writeMobileStatus(w, r)
}

func (s *Server) handleMobileEnable(w http.ResponseWriter, r *http.Request) {
	if s.mobile == nil {
		writeAPIError(w, r, http.StatusConflict, "mobile_unavailable", "mobile access is unavailable")
		return
	}
	if err := s.mobile.Enable(); err != nil {
		writeAPIError(w, r, http.StatusConflict, "mobile_listen_failed", err.Error())
		return
	}
	if err := s.setMobileEnabled(r.Context(), true); err != nil {
		s.mobile.Disable()
		writeMappedError(w, r, err)
		return
	}
	s.writeMobileStatus(w, r)
}

func (s *Server) handleMobileDisable(w http.ResponseWriter, r *http.Request) {
	if s.mobile != nil {
		s.mobile.Disable()
	}
	if err := s.setMobileEnabled(r.Context(), false); err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.writeMobileStatus(w, r)
}

func (s *Server) handleMobilePairing(w http.ResponseWriter, r *http.Request) {
	if s.mobile == nil || !s.mobile.listening() {
		writeAPIError(w, r, http.StatusConflict, "mobile_disabled", "mobile access is not enabled")
		return
	}
	endpoints := s.mobile.endpoints()
	if len(endpoints) == 0 {
		writeAPIError(w, r, http.StatusConflict, "mobile_no_endpoints", "no reachable network address was found")
		return
	}
	instanceID, err := s.mobile.instanceID(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	now := s.opts.Now()
	expiresAt := now.Add(mobilePairingTTL)
	ticket := "pair_" + randomHex(24)
	urls := make([]string, 0, len(endpoints))
	for _, endpoint := range endpoints {
		urls = append(urls, endpoint.URL)
	}
	payloadValue := mobilePairingPayload{
		Version:     1,
		InstanceID:  instanceID,
		Name:        mobileServerName(),
		Endpoints:   urls,
		Ticket:      ticket,
		ExpiresAt:   expiresAt.UnixMilli(),
		Fingerprint: s.mobile.fingerprint,
		APIVersion:  protocol.Version,
	}
	raw, err := json.Marshal(payloadValue)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	qr, err := qrcode.Encode(string(raw), qrcode.Medium, 512)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.mobile.setPairing(ticket, expiresAt)
	writeJSON(w, http.StatusOK, map[string]any{
		"pairing": MobilePairing{
			Payload:     string(raw),
			QRDataURL:   "data:image/png;base64," + base64.StdEncoding.EncodeToString(qr),
			ExpiresAt:   expiresAt,
			Endpoints:   endpoints,
			Fingerprint: s.mobile.fingerprint,
		},
	})
}

func (s *Server) handleMobileDevices(w http.ResponseWriter, r *http.Request) {
	devices, err := s.store.listMobileDevices(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	out := make([]MobileDeviceInfo, 0, len(devices))
	for _, device := range devices {
		out = append(out, s.mobileDeviceInfo(device))
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": out})
}

func (s *Server) handleMobileDevicePatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len(name) > 80 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "device name must be 1-80 bytes")
		return
	}
	id := r.PathValue("id")
	if err := s.store.renameMobileDevice(r.Context(), id, name); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeAPIError(w, r, http.StatusNotFound, "not_found", "mobile device not found")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	device, err := s.store.mobileDeviceByID(r.Context(), id)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"device": s.mobileDeviceInfo(device)})
}

func (s *Server) handleMobileDeviceRevoke(w http.ResponseWriter, r *http.Request) {
	if err := s.store.revokeMobileDevice(r.Context(), r.PathValue("id"), s.opts.Now().UnixMilli()); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeAPIError(w, r, http.StatusNotFound, "not_found", "mobile device not found")
			return
		}
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func mobilePairProofMessage(ticket string) []byte {
	return []byte(mobilePairProofPrefix + ticket)
}

func (s *Server) handleMobilePairClaim(w http.ResponseWriter, r *http.Request) {
	if s.mobile == nil || !s.mobile.listening() {
		writeAPIError(w, r, http.StatusConflict, "mobile_disabled", "mobile access is not enabled")
		return
	}
	var body struct {
		Ticket     string `json:"ticket"`
		DeviceName string `json:"deviceName"`
		Platform   string `json:"platform"`
		AppVersion string `json:"appVersion"`
		PublicKey  string `json:"publicKey"`
		Proof      string `json:"proof"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	name := strings.TrimSpace(body.DeviceName)
	if name == "" || len(name) > 80 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "device name must be 1-80 bytes")
		return
	}
	platform := strings.TrimSpace(body.Platform)
	if len(platform) > 32 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "platform is too long")
		return
	}
	appVersion := strings.TrimSpace(body.AppVersion)
	if len(appVersion) > 64 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "app version is too long")
		return
	}
	publicKey, err := base64.StdEncoding.DecodeString(strings.TrimSpace(body.PublicKey))
	if err != nil || len(publicKey) != ed25519.PublicKeySize {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "publicKey must be a base64 Ed25519 public key")
		return
	}
	proof, err := base64.StdEncoding.DecodeString(strings.TrimSpace(body.Proof))
	if err != nil || len(proof) != ed25519.SignatureSize {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "proof must be a base64 Ed25519 signature")
		return
	}
	if strings.TrimSpace(body.Ticket) == "" || !ed25519.Verify(ed25519.PublicKey(publicKey), mobilePairProofMessage(body.Ticket), proof) {
		writeAPIError(w, r, http.StatusUnauthorized, "invalid_pairing", "pairing code is invalid or expired")
		return
	}
	if !s.mobile.consumePairing(body.Ticket) {
		writeAPIError(w, r, http.StatusUnauthorized, "invalid_pairing", "pairing code is invalid or expired")
		return
	}
	now := s.opts.Now()
	token := "mdt_" + randomHex(32)
	device := MobileDevice{
		ID:          "dev_" + randomHex(8),
		Name:        name,
		Platform:    platform,
		AppVersion:  appVersion,
		PublicKey:   publicKey,
		TokenHash:   hashToken(token),
		TokenPrefix: token[:12],
		CreatedAt:   now.UnixMilli(),
	}
	if err := s.store.insertMobileDevice(r.Context(), device); err != nil {
		writeMappedError(w, r, err)
		return
	}
	instanceID, err := s.mobile.instanceID(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deviceId":    device.ID,
		"deviceToken": token,
		"instanceId":  instanceID,
		"apiVersion":  protocol.Version,
		"name":        mobileServerName(),
	})
}

func (s *Server) mobileUser(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := bearerToken(r)
		if !strings.HasPrefix(token, "mdt_") {
			writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "mobile device token is required")
			return
		}
		device, err := s.store.mobileDeviceByTokenHash(r.Context(), hashToken(token))
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid mobile device token")
				return
			}
			writeMappedError(w, r, err)
			return
		}
		if device.RevokedAt != nil {
			writeAPIError(w, r, http.StatusUnauthorized, "device_revoked", "mobile device has been revoked")
			return
		}
		_ = s.store.touchMobileDevice(r.Context(), device.ID, s.opts.Now().UnixMilli())
		next(w, r.WithContext(context.WithValue(r.Context(), mobileDeviceContextKey{}, device)))
	}
}

func mobileDeviceFromContext(ctx context.Context) (MobileDevice, bool) {
	device, ok := ctx.Value(mobileDeviceContextKey{}).(MobileDevice)
	return device, ok
}

func (s *Server) handleMobileMe(w http.ResponseWriter, r *http.Request) {
	device, ok := mobileDeviceFromContext(r.Context())
	if !ok {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "mobile device token is required")
		return
	}
	instanceID, err := s.mobile.instanceID(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"instanceId": instanceID,
		"name":       mobileServerName(),
		"deviceId":   device.ID,
		"deviceName": device.Name,
		"platform":   device.Platform,
		"appVersion": device.AppVersion,
		"apiVersion": protocol.Version,
	})
}
