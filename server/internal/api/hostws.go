package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (s *Server) handleHostConnect(w http.ResponseWriter, r *http.Request) {
	token := bearerToken(r)
	if token == "" {
		writeAPIError(w, r, http.StatusUnauthorized, protocol.ErrUnauthorized, "missing host token")
		return
	}
	host, err := s.hosts.Authenticate(r.Context(), token)
	if err != nil {
		status, code, message := mapAPIError(err)
		writeAPIError(w, r, status, code, message)
		return
	}

	hc := newHostConn(host.ID, s.opts.Now)
	opts := protocol.Options{
		Handler: func(ctx context.Context, method string, params json.RawMessage) (any, error) {
			return s.handleHostRequest(ctx, hc, host, method, params)
		},
		Notifications: func(ctx context.Context, method string, params json.RawMessage) {
			s.handleHostNotification(ctx, hc, method, params)
		},
		Streams: func(_ context.Context, event protocol.StreamEvent) {
			hc.Dispatch(event)
		},
		BusyCode:   protocol.ErrHostBusy,
		ClosedCode: protocol.ErrHostOffline,
		Logger:     s.logger,
		OnReady:    func(conn *protocol.Conn) { hc.setConn(conn) },
	}
	conn, err := protocol.Accept(w, r, opts)
	if err != nil {
		return
	}

	helloTimer := time.AfterFunc(5*time.Second, func() {
		if !hc.helloDone() {
			hc.closeWith(websocket.StatusCode(4002), "hello timeout")
		}
	})
	go func() {
		defer helloTimer.Stop()
		<-conn.Done()
		s.hosts.MarkOffline(host.ID, hc)
		hc.Close()
	}()
}

func (s *Server) handleHostRequest(ctx context.Context, hc *HostConn, host Host, method string, params json.RawMessage) (any, error) {
	switch method {
	case protocol.MethodHostHello:
		var hello protocol.HostHello
		if err := protocol.Decode(params, &hello); err != nil {
			return nil, protocol.InvalidParamsError("invalid hello")
		}
		negotiated, ok := negotiateHostProtocol(hello)
		if !ok {
			return nil, protocol.Errorf(protocol.ErrUnsupportedVersion,
				fmt.Sprintf("unsupported protocol: host supports %d-%d, API supports %d-%d",
					helloRangeMin(hello), helloRangeMax(hello), protocol.MinSupportedVersion, protocol.Version))
		}
		if hello.HostID != host.ID {
			return nil, protocol.Errorf(protocol.ErrForbidden, "host ID does not match the token")
		}
		capabilities := hello.Capabilities
		if len(capabilities) == 0 {
			capabilities = json.RawMessage("{}")
		}
		if !json.Valid(capabilities) {
			return nil, protocol.InvalidParamsError("capabilities must be valid JSON")
		}
		now := s.opts.Now().UnixMilli()
		if err := s.store.updateHostHello(ctx, host.ID, hello.Platform, hello.Arch,
			hello.HostVersion, string(capabilities), negotiated, now); err != nil {
			return nil, err
		}
		hc.setCapabilities(capabilities)
		first := hc.markHello()
		if old := s.hosts.MarkOnline(host.ID, hc); old != nil && old != hc {
			old.closeWith(websocket.StatusCode(4001), "superseded by a new connection")
		}
		if first {
			go s.monitorHeartbeat(hc)
		}
		return protocol.HostHelloResult{
			ServerTime:          s.opts.Now(),
			ConnectionID:        randomHex(8),
			HeartbeatIntervalMS: 20_000,
			Protocol:            negotiated,
			ServerCapabilities:  s.serverCapabilities(),
		}, nil
	case protocol.MethodHostBotCLIToken:
		var request protocol.BotCLITokenParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid bot CLI token request")
		}
		if strings.TrimSpace(request.BotID) == "" || strings.TrimSpace(request.ChatID) == "" {
			return nil, protocol.InvalidParamsError("bot and chat are required")
		}
		return s.mintBotCLIToken(ctx, host.ID, request.BotID, request.ChatID)
	case protocol.MethodProviderResolve:
		var request protocol.ProviderResolveParams
		if err := protocol.Decode(params, &request); err != nil || request.ProviderID == "" {
			return nil, protocol.InvalidParamsError("invalid provider ID")
		}
		if err := hc.AllowResolve(request.ProviderID); err != nil {
			return nil, err
		}
		cfg, err := s.providers.Get(ctx, request.ProviderID)
		if err != nil {
			return nil, protocol.Errorf(protocol.ErrProviderResolve, "provider cannot be resolved")
		}
		return protocol.ProviderResolveResult{Provider: protocol.ProviderCredential{
			ID: cfg.ID, Harness: string(cfg.Harness), Name: cfg.Metadata().Name,
			BaseURL: cfg.BaseURL, Model: cfg.Model, AuthStyle: cfg.Metadata().AuthStyle,
			APIKey: cfg.APIKey.Reveal(),
		}}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func (s *Server) handleHostNotification(_ context.Context, hc *HostConn, method string, params json.RawMessage) {
	switch method {
	case protocol.MethodHostHeartbeat:
		hc.touch()
		_ = s.store.touchHost(context.Background(), hc.HostID(), s.opts.Now().UnixMilli())
	case protocol.MethodHostGoingAway:
		var away protocol.GoingAway
		_ = json.Unmarshal(params, &away)
		hc.closeWith(websocket.StatusNormalClosure, away.Reason)
	}
}

func (s *Server) monitorHeartbeat(hc *HostConn) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-hc.Done():
			return
		case <-ticker.C:
			if hc.silentFor() > 60*time.Second {
				hc.closeWith(websocket.StatusCode(4003), "heartbeat timeout")
				return
			}
		}
	}
}

func bearerToken(r *http.Request) string {
	const prefix = "Bearer "
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, prefix) {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(header, prefix))
}

func (c *HostConn) closeWith(code websocket.StatusCode, reason string) {
	if conn := c.Conn(); conn != nil {
		_ = conn.Close(code, reason)
	}
	c.Close()
}

// Done is closed when the host connection ends.
func (c *HostConn) Done() <-chan struct{} {
	conn := c.Conn()
	if conn == nil {
		closed := make(chan struct{})
		close(closed)
		return closed
	}
	return conn.Done()
}

func helloRangeMin(hello protocol.HostHello) int {
	min, _ := hello.HostProtocolRange()
	return min
}

func helloRangeMax(hello protocol.HostHello) int {
	_, max := hello.HostProtocolRange()
	return max
}

// negotiateHostProtocol chooses the highest protocol version in the
// intersection of the host and API ranges.
func negotiateHostProtocol(hello protocol.HostHello) (int, bool) {
	hostMin, hostMax := hello.HostProtocolRange()
	low := hostMin
	if protocol.MinSupportedVersion > low {
		low = protocol.MinSupportedVersion
	}
	high := hostMax
	if protocol.Version < high {
		high = protocol.Version
	}
	if low > high {
		return 0, false
	}
	return high, true
}

func (s *Server) serverCapabilities() json.RawMessage {
	data, _ := json.Marshal(map[string]any{
		"meta":                true,
		"protocolNegotiation": true,
		"updatePolicy":        true,
		"downgradeGuard":      true,
		"minHostProtocol":     protocol.MinSupportedVersion,
		"maxHostProtocol":     protocol.Version,
	})
	return data
}
