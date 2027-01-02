package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// ErrInvalidEnrollment means an enrollment token is missing, expired, or used.
var ErrInvalidEnrollment = errors.New("api: invalid enrollment token")

// HostInfo is the client-facing host registry row.
type HostInfo struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Online     bool       `json:"online"`
	Platform   string     `json:"platform"`
	Arch       string     `json:"arch"`
	Version    string     `json:"version"`
	Protocol   int        `json:"protocol,omitempty"`
	Revoked    bool       `json:"revoked"`
	LastSeenAt *time.Time `json:"lastSeenAt"`
}

// EnrollmentTokenInfo is the client-facing enrollment token row.
type EnrollmentTokenInfo struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
	Used      bool      `json:"used"`
	UsedBy    string    `json:"usedBy,omitempty"`
}

type hostRegistry struct {
	st  *store
	now func() time.Time

	mu     sync.Mutex
	online map[string]*HostConn
}

func newHostRegistry(st *store, now func() time.Time) *hostRegistry {
	return &hostRegistry{st: st, now: now, online: make(map[string]*HostConn)}
}

func (r *hostRegistry) CreateEnrollmentToken(ctx context.Context, label string, ttl time.Duration) (EnrollmentTokenInfo, string, error) {
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	label = strings.TrimSpace(label)
	if len(label) > 80 {
		return EnrollmentTokenInfo{}, "", fmt.Errorf("api: enrollment label is too long")
	}
	raw := "ent_" + randomHex(32)
	sum := sha256.Sum256([]byte(raw))
	now := r.now()
	rec := EnrollmentToken{
		ID: "ent_" + randomHex(16), TokenHash: sum[:], Label: label,
		CreatedAt: now.UnixMilli(), ExpiresAt: now.Add(ttl).UnixMilli(),
	}
	if err := r.st.insertEnrollmentToken(ctx, rec); err != nil {
		return EnrollmentTokenInfo{}, "", err
	}
	return EnrollmentTokenInfo{
		ID: rec.ID, Label: rec.Label,
		CreatedAt: time.UnixMilli(rec.CreatedAt), ExpiresAt: time.UnixMilli(rec.ExpiresAt),
	}, raw, nil
}

func (r *hostRegistry) ListEnrollmentTokens(ctx context.Context) ([]EnrollmentTokenInfo, error) {
	records, err := r.st.listEnrollmentTokens(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]EnrollmentTokenInfo, 0, len(records))
	for _, rec := range records {
		info := EnrollmentTokenInfo{
			ID: rec.ID, Label: rec.Label,
			CreatedAt: time.UnixMilli(rec.CreatedAt), ExpiresAt: time.UnixMilli(rec.ExpiresAt),
			Used: rec.UsedAt != nil,
		}
		if rec.UsedHostID != nil {
			info.UsedBy = *rec.UsedHostID
		}
		out = append(out, info)
	}
	return out, nil
}

func (r *hostRegistry) DeleteEnrollmentToken(ctx context.Context, id string) error {
	return r.st.deleteEnrollmentToken(ctx, id)
}

func (r *hostRegistry) Enroll(ctx context.Context, raw, name, platform, arch, version string) (HostInfo, string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 80 {
		return HostInfo{}, "", fmt.Errorf("api: host name must be 1-80 bytes")
	}
	sum := sha256.Sum256([]byte(raw))
	hostToken := "hstt_" + randomHex(32)
	hostHash := sha256.Sum256([]byte(hostToken))
	now := r.now()
	host := Host{
		ID: "hst_" + randomHex(16), Name: name,
		TokenHash: hostHash[:], TokenPrefix: hostToken[:12],
		Platform: platform, Arch: arch, AgentVersion: version,
		CapabilitiesJSON: "{}", CreatedAt: now.UnixMilli(),
	}
	ok, err := r.st.redeemEnrollmentToken(ctx, sum[:], host, now.UnixMilli())
	if err != nil {
		return HostInfo{}, "", err
	}
	if !ok {
		return HostInfo{}, "", ErrInvalidEnrollment
	}
	return hostInfo(host, false), hostToken, nil
}

func (r *hostRegistry) Authenticate(ctx context.Context, raw string) (Host, error) {
	sum := sha256.Sum256([]byte(raw))
	host, err := r.st.hostByTokenHash(ctx, sum[:])
	if errors.Is(err, sql.ErrNoRows) {
		return Host{}, protocol.Errorf(protocol.ErrUnauthorized, "invalid host token")
	}
	if err != nil {
		return Host{}, err
	}
	if host.RevokedAt != nil {
		return Host{}, protocol.Errorf(protocol.ErrForbidden, "host is revoked")
	}
	return host, nil
}

func (r *hostRegistry) List(ctx context.Context) ([]HostInfo, error) {
	hosts, err := r.st.listHosts(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]HostInfo, 0, len(hosts))
	for _, host := range hosts {
		out = append(out, hostInfo(host, r.IsOnline(host.ID)))
	}
	return out, nil
}

func (r *hostRegistry) Get(ctx context.Context, id string) (HostInfo, error) {
	host, err := r.st.hostByID(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return HostInfo{}, ErrNotFound
	}
	if err != nil {
		return HostInfo{}, err
	}
	return hostInfo(host, r.IsOnline(id)), nil
}

func (r *hostRegistry) Revoke(ctx context.Context, id string) error {
	if _, err := r.st.hostByID(ctx, id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if err := r.st.revokeHost(ctx, id, r.now().UnixMilli()); err != nil {
		return err
	}
	r.CloseHost(id)
	return nil
}

func (r *hostRegistry) UpdateName(ctx context.Context, id, name string) (HostInfo, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 80 {
		return HostInfo{}, fmt.Errorf("api: host name must be 1-80 bytes")
	}
	if _, err := r.st.hostByID(ctx, id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return HostInfo{}, ErrNotFound
		}
		return HostInfo{}, err
	}
	if err := r.st.updateHostName(ctx, id, name); err != nil {
		return HostInfo{}, err
	}
	return r.Get(ctx, id)
}

func (r *hostRegistry) MarkOnline(hostID string, conn *HostConn) *HostConn {
	r.mu.Lock()
	old := r.online[hostID]
	r.online[hostID] = conn
	r.mu.Unlock()
	return old
}

func (r *hostRegistry) MarkOffline(hostID string, conn *HostConn) {
	r.mu.Lock()
	if r.online[hostID] == conn {
		delete(r.online, hostID)
	}
	r.mu.Unlock()
}

func (r *hostRegistry) IsOnline(hostID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.online[hostID] != nil
}

func (r *hostRegistry) Connection(hostID string) (*HostConn, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	conn := r.online[hostID]
	return conn, conn != nil
}

func (r *hostRegistry) CloseHost(hostID string) {
	if conn, ok := r.Connection(hostID); ok {
		conn.Close()
	}
}

func (r *hostRegistry) Close() {
	r.mu.Lock()
	conns := make([]*HostConn, 0, len(r.online))
	for _, conn := range r.online {
		conns = append(conns, conn)
	}
	r.online = make(map[string]*HostConn)
	r.mu.Unlock()
	for _, conn := range conns {
		conn.Close()
	}
}

func hostInfo(host Host, online bool) HostInfo {
	info := HostInfo{
		ID: host.ID, Name: host.Name, Online: online,
		Platform: host.Platform, Arch: host.Arch, Version: host.AgentVersion,
		Protocol: host.Protocol, Revoked: host.RevokedAt != nil,
	}
	if host.LastSeenAt != nil {
		value := time.UnixMilli(*host.LastSeenAt)
		info.LastSeenAt = &value
	}
	return info
}

// HostConn is an API-side host connection plus its resolve grants and streams.
type HostConn struct {
	conn   *protocol.Conn
	hostID string
	now    func() time.Time

	mu           sync.Mutex
	grants       map[string]time.Time
	resolves     []time.Time
	streams      map[string]*Stream
	closed       bool
	hello        bool
	lastSeen     time.Time
	capabilities map[string]bool
}

func newHostConn(hostID string, now func() time.Time) *HostConn {
	return &HostConn{
		hostID: hostID, now: now,
		grants: make(map[string]time.Time), streams: make(map[string]*Stream),
	}
}

func (c *HostConn) HostID() string { return c.hostID }

// setCapabilities records the boolean capability map sent in host.hello.
func (c *HostConn) setCapabilities(raw json.RawMessage) {
	parsed := map[string]bool{}
	_ = json.Unmarshal(raw, &parsed)
	c.mu.Lock()
	c.capabilities = parsed
	c.mu.Unlock()
}

// Capability reports the advertised value of one host capability and whether
// the host included that key in its hello capability map.
func (c *HostConn) Capability(name string) (supported, present bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	value, ok := c.capabilities[name]
	return value, ok
}

func (c *HostConn) setConn(conn *protocol.Conn) {
	c.mu.Lock()
	c.conn = conn
	c.lastSeen = c.now()
	c.mu.Unlock()
}

func (c *HostConn) Conn() *protocol.Conn {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.conn
}

func (c *HostConn) Call(ctx context.Context, method string, params, result any) error {
	conn := c.Conn()
	if conn == nil {
		return protocol.Errorf(protocol.ErrHostOffline, "host is offline")
	}
	return conn.Call(ctx, method, params, result)
}

func (c *HostConn) Notify(ctx context.Context, method string, params any) error {
	conn := c.Conn()
	if conn == nil {
		return protocol.Errorf(protocol.ErrHostOffline, "host is offline")
	}
	return conn.Notify(ctx, method, params)
}

func (c *HostConn) markHello() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	first := !c.hello
	c.hello = true
	c.lastSeen = c.now()
	return first
}

func (c *HostConn) helloDone() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.hello
}

func (c *HostConn) touch() {
	c.mu.Lock()
	c.lastSeen = c.now()
	c.mu.Unlock()
}

func (c *HostConn) silentFor() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.lastSeen.IsZero() {
		return 0
	}
	return c.now().Sub(c.lastSeen)
}

// Grant allows the host to resolve one provider ID for five minutes.
func (c *HostConn) Grant(providerID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.grants[providerID] = c.now().Add(5 * time.Minute)
}

// AllowResolve checks the grant and a per-connection rate limit.
func (c *HostConn) AllowResolve(providerID string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if expiry, ok := c.grants[providerID]; !ok || now.After(expiry) {
		return protocol.Errorf(protocol.ErrForbidden, "provider resolve was not granted")
	}
	cutoff := now.Add(-time.Minute)
	kept := c.resolves[:0]
	for _, at := range c.resolves {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	c.resolves = kept
	if len(c.resolves) >= 120 {
		return protocol.RetryableErrorf(protocol.ErrRateLimited, "too many provider resolves")
	}
	c.resolves = append(c.resolves, now)
	return nil
}

// Stream is one API-side subscription to host stream events.
type Stream struct {
	ID     string
	Events chan protocol.StreamEvent
	done   chan struct{}
	once   sync.Once
}

func (s *Stream) Done() <-chan struct{} { return s.done }

func (s *Stream) Close() { s.once.Do(func() { close(s.done) }) }

func (c *HostConn) RegisterStream(id string, buffer int) (*Stream, error) {
	if !protocol.ValidStreamID(id) {
		return nil, fmt.Errorf("api: invalid stream ID")
	}
	if buffer <= 0 {
		buffer = 256
	}
	stream := &Stream{ID: id, Events: make(chan protocol.StreamEvent, buffer), done: make(chan struct{})}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, protocol.Errorf(protocol.ErrHostOffline, "host is offline")
	}
	if _, exists := c.streams[id]; exists {
		c.mu.Unlock()
		return nil, fmt.Errorf("api: duplicate stream ID")
	}
	c.streams[id] = stream
	c.mu.Unlock()
	return stream, nil
}

func (c *HostConn) UnregisterStream(id string) {
	c.mu.Lock()
	stream := c.streams[id]
	delete(c.streams, id)
	c.mu.Unlock()
	if stream != nil {
		stream.Close()
	}
}

func (c *HostConn) Dispatch(event protocol.StreamEvent) {
	c.mu.Lock()
	stream := c.streams[event.StreamID]
	if stream == nil {
		c.mu.Unlock()
		return
	}
	select {
	case stream.Events <- event:
		c.mu.Unlock()
	default:
		delete(c.streams, event.StreamID)
		c.mu.Unlock()
		stream.Close()
	}
}

func (c *HostConn) Close() {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	conn := c.conn
	streams := make([]*Stream, 0, len(c.streams))
	for _, stream := range c.streams {
		streams = append(streams, stream)
	}
	c.streams = make(map[string]*Stream)
	c.mu.Unlock()
	for _, stream := range streams {
		stream.Close()
	}
	if conn != nil {
		conn.CloseNow()
	}
}
