package protocol

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"time"
)

const redactedSecret = "[redacted]"

// ProviderCredential is the key-bearing provider configuration sent only to a
// host that holds a resolve grant. JSON marshaling intentionally includes the
// key because the protocol must transmit it; String, GoString, Format, and
// LogValue redact it.
type ProviderCredential struct {
	ID        string `json:"id"`
	Harness   string `json:"harness"`
	Name      string `json:"name"`
	BaseURL   string `json:"baseUrl"`
	Model     string `json:"model"`
	AuthStyle string `json:"authStyle,omitempty"`
	APIKey    string `json:"apiKey"`
}

// Redacted returns a copy safe for logging.
func (p ProviderCredential) Redacted() ProviderCredential {
	p.APIKey = redactedSecret
	return p
}

func (p ProviderCredential) String() string {
	return fmt.Sprintf(
		"protocol.ProviderCredential{ID:%q Harness:%q Name:%q BaseURL:%q Model:%q AuthStyle:%q APIKey:%s}",
		p.ID, p.Harness, p.Name, p.BaseURL, p.Model, p.AuthStyle, redactedSecret,
	)
}

func (p ProviderCredential) GoString() string {
	return p.String()
}

// Format redacts every formatting verb. JSON marshaling is unaffected.
func (p ProviderCredential) Format(state fmt.State, verb rune) {
	switch verb {
	case 'v':
		if state.Flag('+') {
			io.WriteString(state, p.GoString())
			return
		}
		io.WriteString(state, p.String())
	case 's':
		io.WriteString(state, p.String())
	case 'q':
		fmt.Fprintf(state, "%q", p.String())
	default:
		fmt.Fprintf(state, "%%!%c(protocol.ProviderCredential)", verb)
	}
}

func (p ProviderCredential) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("id", p.ID),
		slog.String("harness", p.Harness),
		slog.String("name", p.Name),
		slog.String("baseUrl", p.BaseURL),
		slog.String("model", p.Model),
		slog.String("authStyle", p.AuthStyle),
		slog.String("apiKey", redactedSecret),
	)
}

// SessionError is a sanitized session error.
type SessionError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ActivitySubagent is one child agent.
type ActivitySubagent struct {
	ID       string  `json:"id"`
	Label    string  `json:"label"`
	State    string  `json:"state"`
	ToolName *string `json:"toolName"`
	Kind     *string `json:"kind"`
}

// ActivitySummary mirrors activity.Summary on the wire.
type ActivitySummary struct {
	State         string             `json:"state"`
	WorkingMode   string             `json:"workingMode,omitempty"`
	ToolName      *string            `json:"toolName"`
	Unread        bool               `json:"unread"`
	Outcome       *string            `json:"outcome"`
	Since         int64              `json:"since"`
	Source        string             `json:"source"`
	Prompt        *string            `json:"prompt"`
	Message       *string            `json:"message"`
	AttentionKind *string            `json:"attentionKind"`
	Subagents     []ActivitySubagent `json:"subagents"`
}

// SessionIDParams identifies one session.
type SessionIDParams struct {
	SessionID string `json:"sessionId"`
}

// ProviderResolveParams asks the API for one provider configuration.
type ProviderResolveParams struct {
	ProviderID string `json:"providerId"`
}

// ProviderResolveResult carries the resolved provider.
type ProviderResolveResult struct {
	Provider ProviderCredential `json:"provider"`
}

// ProviderProbeParams asks a host to probe one provider.
type ProviderProbeParams struct {
	ProviderID string `json:"providerId"`
}

// ProbeResult is the sanitized connectivity result.
type ProbeResult struct {
	OK        bool   `json:"ok"`
	Code      string `json:"code"`
	Status    int    `json:"status"`
	LatencyMS int64  `json:"latencyMs"`
	Message   string `json:"message"`
}

// ProviderProbeResult wraps a probe result.
type ProviderProbeResult struct {
	Probe ProbeResult `json:"probe"`
}

// HostHello is sent by a host immediately after connecting.
//
// ProtocolVersion is kept for old APIs that still require exact equality; new
// hosts set it to LegacyVersion and advertise the supported interval in
// ProtocolMin/ProtocolMax. A host that only sets ProtocolVersion is treated as
// supporting exactly that version.
type HostHello struct {
	ProtocolVersion int             `json:"protocolVersion"`
	ProtocolMin     int             `json:"protocolMin,omitempty"`
	ProtocolMax     int             `json:"protocolMax,omitempty"`
	HostID          string          `json:"hostId"`
	HostVersion     string          `json:"hostVersion"`
	Platform        string          `json:"platform"`
	Arch            string          `json:"arch"`
	Capabilities    json.RawMessage `json:"capabilities,omitempty"`
}

// HostProtocolRange returns the host's advertised protocol interval. An
// old-style hello with only ProtocolVersion yields a single-version range.
func (h HostHello) HostProtocolRange() (int, int) {
	min, max := h.ProtocolMin, h.ProtocolMax
	if min <= 0 && max <= 0 {
		v := h.ProtocolVersion
		if v <= 0 {
			v = LegacyVersion
		}
		return v, v
	}
	if min <= 0 {
		min = max
	}
	if max <= 0 {
		max = min
	}
	if min > max {
		min, max = max, min
	}
	return min, max
}

// HostHelloResult is the API's hello acknowledgement.
type HostHelloResult struct {
	ServerTime          time.Time       `json:"serverTime"`
	ConnectionID        string          `json:"connectionId"`
	HeartbeatIntervalMS int64           `json:"heartbeatIntervalMs"`
	Protocol            int             `json:"protocol,omitempty"`
	ServerCapabilities  json.RawMessage `json:"serverCapabilities,omitempty"`
}

// Heartbeat is the host liveness notification.
type Heartbeat struct {
	SentAt time.Time `json:"sentAt"`
}

// GoingAway announces a graceful host disconnect.
type GoingAway struct {
	Reason string `json:"reason,omitempty"`
}

// TerminalAttachParams opens one terminal stream.
type TerminalAttachParams struct {
	StreamID  string `json:"streamId"`
	SessionID string `json:"sessionId"`
	ClientID  string `json:"clientId"`
	Cols      uint16 `json:"cols"`
	Rows      uint16 `json:"rows"`
}

// TerminalAttachResult describes the attached terminal. The snapshot follows
// as terminal.snapshot stream events.
type TerminalAttachResult struct {
	StreamID      string `json:"streamId"`
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	State         string `json:"state"`
	Truncated     bool   `json:"truncated"`
	DroppedBytes  int64  `json:"droppedBytes"`
	Cols          uint16 `json:"cols"`
	Rows          uint16 `json:"rows"`
}

// TerminalLeaseParams acquires, takes over, or releases the input lease.
type TerminalLeaseParams struct {
	StreamID string `json:"streamId"`
	Action   string `json:"action"` // acquire, takeover, release
}

// TerminalLeaseResult reports whether the caller holds the lease.
type TerminalLeaseResult struct {
	Acquired bool `json:"acquired"`
}

// TerminalInputParams carries raw terminal input.
type TerminalInputParams struct {
	StreamID string `json:"streamId"`
	DataB64  string `json:"dataB64"`
}

// TerminalResizeParams resizes the PTY.
type TerminalResizeParams struct {
	StreamID string `json:"streamId"`
	Cols     uint16 `json:"cols"`
	Rows     uint16 `json:"rows"`
}

// TerminalDetachParams closes a terminal stream.
type TerminalDetachParams struct {
	StreamID string `json:"streamId"`
}

// StreamCancelParams cancels a stream.
type StreamCancelParams struct {
	StreamID string `json:"streamId"`
}

// TerminalSnapshotEvent is one snapshot chunk.
type TerminalSnapshotEvent struct {
	DataB64 string `json:"dataB64"`
}

// TerminalDataEvent is one live output chunk.
type TerminalDataEvent struct {
	DataB64 string `json:"dataB64"`
}

// TerminalLaggedEvent notifies the viewer that bytes were dropped.
type TerminalLaggedEvent struct {
	DroppedBytes int64 `json:"droppedBytes"`
}

// TerminalExitEvent reports the process exit.
type TerminalExitEvent struct {
	ExitCode  *int `json:"exitCode"`
	Requested bool `json:"requested"`
	OK        bool `json:"ok"`
}

// HostUpgradeParams asks a remote host whose administrator opted in to stage
// and adopt a runtime version. Hosts without allowRemoteUpgrade reject it.
type HostUpgradeParams struct {
	TargetVersion string `json:"targetVersion"`
}

type HostUpgradeResult struct {
	Accepted      bool   `json:"accepted"`
	TargetVersion string `json:"targetVersion,omitempty"`
}
