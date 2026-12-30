// Package sessiond implements the frozen icode-sessiond core protocol (v1)
// and the session owner daemon. The core v1 methods and event shapes are
// frozen: future releases may add methods/events gated by capabilities, but
// must not change existing semantics, so new hosts can always adopt old slots.
package sessiond

import (
	"encoding/json"
	"github.com/icodehq/icode-workbench/server/internal/runtime"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// ProtocolVersion is the frozen daemon core protocol version.
const ProtocolVersion = runtime.DaemonProtocolVersion

// RPC method names (frozen core v1).
const (
	MethodHello                 = "daemon.hello"
	MethodPing                  = "daemon.ping"
	MethodShutdown              = "daemon.shutdown"
	MethodSessionList           = "session.list"
	MethodSessionSpawn          = "session.spawn"
	MethodSessionAttach         = "session.attach"
	MethodSessionAck            = "session.ack"
	MethodSessionCommit         = "session.commit"
	MethodSessionDetach         = "session.detach"
	MethodSessionStop           = "session.stop"
	MethodSessionRemove         = "session.remove"
	MethodPTYAttach             = "pty.attach"
	MethodPTYInput              = "pty.input"
	MethodPTYResize             = "pty.resize"
	MethodPTYLease              = "pty.lease"
	MethodChatAdapters          = "chat.adapters"
	MethodChatPrompt            = "chat.prompt"
	MethodChatSteer             = "chat.steer"
	MethodChatCancel            = "chat.cancel"
	MethodChatRespond           = "chat.respond"
	MethodChatCommands          = "chat.commands"
	MethodChatSetPermissionMode = "chat.setPermissionMode"
	MethodChatStopBackground    = "chat.stopBackgroundTask"
	MethodActivityAck           = "activity.ack"
)

// Notification methods.
const (
	NotifyEvent    = "event"
	NotifyActivity = "activity"
	NotifyClosed   = "session.closed"
)

// Capabilities advertised by this daemon implementation.
var Capabilities = []string{
	"core.v1", "terminal.v1", "chat.v1", "activity.v1", "spool.v1", "multi-slot.v1",
}

type Request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type Response struct {
	ID     string             `json:"id"`
	Result json.RawMessage    `json:"result,omitempty"`
	Error  *protocol.RPCError `json:"error,omitempty"`
}

type Notification struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type HelloParams struct {
	Token              string   `json:"token"`
	Client             string   `json:"client"`
	ClientVersion      string   `json:"clientVersion"`
	HostID             string   `json:"hostId"`
	ProtocolMin        int      `json:"protocolMin"`
	ProtocolMax        int      `json:"protocolMax"`
	CapabilitiesWanted []string `json:"capabilitiesWanted,omitempty"`
}

type SpoolLimits struct {
	MaxBytesPerSession int64 `json:"maxBytesPerSession"`
	MaxTotalBytes      int64 `json:"maxTotalBytes"`
}

type PendingRequestInfo struct {
	RequestID string          `json:"requestId"`
	Kind      string          `json:"kind"`
	TurnID    string          `json:"turnId,omitempty"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	State     string          `json:"state"`
}

type ChatStreaming struct {
	TurnID string `json:"turnId"`
	Text   string `json:"text"`
}

type SessionInfo struct {
	SessionID       string               `json:"sessionId"`
	IncarnationID   string               `json:"incarnationId"`
	Kind            string               `json:"kind"`
	RuntimeID       string               `json:"runtimeId"`
	PID             int                  `json:"pid,omitempty"`
	State           string               `json:"state"`
	Harness         string               `json:"harness,omitempty"`
	Title           string               `json:"title,omitempty"`
	StartedAt       string               `json:"startedAt,omitempty"`
	LastSeq         int64                `json:"lastSeq"`
	Closed          bool                 `json:"closed,omitempty"`
	Streaming       *ChatStreaming       `json:"streaming,omitempty"`
	ProviderHandle  string               `json:"providerHandle,omitempty"`
	PendingRequests []PendingRequestInfo `json:"pendingRequests,omitempty"`
	Activity        *activity.Summary    `json:"activity,omitempty"`
}

type HelloResult struct {
	SlotID        string        `json:"slotId"`
	DaemonVersion string        `json:"daemonVersion"`
	Protocol      int           `json:"protocol"`
	ProtocolMin   int           `json:"protocolMin"`
	ProtocolMax   int           `json:"protocolMax"`
	Capabilities  []string      `json:"capabilities"`
	Sessions      []SessionInfo `json:"sessions"`
	Spool         SpoolLimits   `json:"spool"`
}

type TerminalSpec struct {
	Argv            []string              `json:"argv"`
	Dir             string                `json:"dir"`
	Env             []string              `json:"env,omitempty"`
	Cols            uint16                `json:"cols,omitempty"`
	Rows            uint16                `json:"rows,omitempty"`
	ScrollbackBytes int                   `json:"scrollbackBytes,omitempty"`
	Harness         string                `json:"harness,omitempty"`
	HarnessVersion  string                `json:"harnessVersion,omitempty"`
	Capabilities    activity.Capabilities `json:"capabilities,omitempty"`
	PrepareActivity bool                  `json:"prepareActivity,omitempty"`
	ActivityRoot    string                `json:"activityRoot,omitempty"`
}

type ChatLaunchWire struct {
	Program string            `json:"program"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	Cwd     string            `json:"cwd,omitempty"`
}

type ChatSpec struct {
	WorktreePath   string         `json:"worktreePath"`
	Title          string         `json:"title"`
	Harness        string         `json:"harness"`
	Launch         ChatLaunchWire `json:"launch"`
	Model          string         `json:"model,omitempty"`
	Effort         string         `json:"effort,omitempty"`
	PermissionMode string         `json:"permissionMode,omitempty"`
	ProviderHandle string         `json:"providerHandle,omitempty"`
	Instructions   string         `json:"instructions,omitempty"`
}

type SpawnParams struct {
	Kind          string        `json:"kind"` // terminal | shell | chat
	SessionID     string        `json:"sessionId"`
	IncarnationID string        `json:"incarnationId"`
	Terminal      *TerminalSpec `json:"terminal,omitempty"`
	Chat          *ChatSpec     `json:"chat,omitempty"`
	CleanupPaths  []string      `json:"cleanupPaths,omitempty"`
}

type SpawnResult struct {
	RuntimeID      string `json:"runtimeId"`
	PID            int    `json:"pid,omitempty"`
	ProviderHandle string `json:"providerHandle,omitempty"`
}

type AttachParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	SinceSeq      int64  `json:"sinceSeq,omitempty"`
}

type AttachResult struct {
	SessionID       string               `json:"sessionId"`
	IncarnationID   string               `json:"incarnationId"`
	Kind            string               `json:"kind"`
	RuntimeID       string               `json:"runtimeId"`
	NextSeq         int64                `json:"nextSeq"`
	Closed          bool                 `json:"closed,omitempty"`
	Snapshot        []byte               `json:"snapshot,omitempty"`
	Truncated       bool                 `json:"truncated,omitempty"`
	DroppedBytes    int64                `json:"droppedBytes,omitempty"`
	Cols            uint16               `json:"cols,omitempty"`
	Rows            uint16               `json:"rows,omitempty"`
	Streaming       *ChatStreaming       `json:"streaming,omitempty"`
	ProviderHandle  string               `json:"providerHandle,omitempty"`
	PendingRequests []PendingRequestInfo `json:"pendingRequests,omitempty"`
	Replay          []Event              `json:"replay,omitempty"`
	Activity        *activity.Summary    `json:"activity,omitempty"`
	ExitCode        *int                 `json:"exitCode,omitempty"`
	ExitRequested   bool                 `json:"exitRequested,omitempty"`
	ExitKnown       bool                 `json:"exitKnown,omitempty"`
}

type AckParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	ThroughSeq    int64  `json:"throughSeq"`
}

type SessionRef struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	Reason        string `json:"reason,omitempty"`
	Requested     bool   `json:"requested,omitempty"`
}

// Event is one ordered session event.
type Event struct {
	SessionID     string          `json:"sessionId"`
	IncarnationID string          `json:"incarnationId"`
	Seq           int64           `json:"seq"`
	BridgeSeq     uint64          `json:"bridgeSeq,omitempty"`
	Type          string          `json:"type"`
	TurnID        string          `json:"turnId,omitempty"`
	Data          json.RawMessage `json:"data,omitempty"`
}

type EventNotification struct {
	Event
}

type ActivityNotification struct {
	SessionID       string           `json:"sessionId"`
	IncarnationID   string           `json:"incarnationId"`
	Harness         string           `json:"harness,omitempty"`
	Summary         activity.Summary `json:"summary"`
	ClaudeSessionID string           `json:"claudeSessionId,omitempty"`
}

// Terminal RPC payloads.
type PTYAttachParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	ClientID      string `json:"clientId"`
	Cols          uint16 `json:"cols,omitempty"`
	Rows          uint16 `json:"rows,omitempty"`
}

type PTYAttachResult struct {
	Snapshot     []byte `json:"snapshot,omitempty"`
	Truncated    bool   `json:"truncated,omitempty"`
	DroppedBytes int64  `json:"droppedBytes,omitempty"`
	Cols         uint16 `json:"cols,omitempty"`
	Rows         uint16 `json:"rows,omitempty"`
	NextSeq      int64  `json:"nextSeq"`
	LeaseOwner   string `json:"leaseOwner,omitempty"`
}

type PTYInputParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	ClientID      string `json:"clientId"`
	Data          []byte `json:"data"`
}

type PTYResizeParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	ClientID      string `json:"clientId"`
	Cols          uint16 `json:"cols"`
	Rows          uint16 `json:"rows"`
}

type PTYLeaseParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	ClientID      string `json:"clientId"`
	Action        string `json:"action"`
}

type PTYLeaseResult struct {
	Acquired bool `json:"acquired"`
}

// Chat RPC payloads.
type ChatPromptParams struct {
	SessionID     string   `json:"sessionId"`
	IncarnationID string   `json:"incarnationId"`
	TurnID        string   `json:"turnId"`
	Text          string   `json:"text"`
	Attachments   []string `json:"attachments,omitempty"`
}

type ChatSteerParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	TurnID        string `json:"turnId"`
	Text          string `json:"text"`
}

type ChatCancelParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	TurnID        string `json:"turnId"`
}

type ChatRespondParams struct {
	SessionID     string   `json:"sessionId"`
	IncarnationID string   `json:"incarnationId"`
	RequestID     string   `json:"requestId"`
	Kind          string   `json:"kind"`
	Decision      string   `json:"decision,omitempty"`
	Answers       []string `json:"answers,omitempty"`
}

type ChatRespondResult struct {
	Accepted bool   `json:"accepted"`
	State    string `json:"state,omitempty"`
}

type ChatCommandsParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	Harness       string `json:"harness"`
}

type ChatCommandsResult struct {
	Commands []CommandInfo `json:"commands"`
}

type CommandInfo struct {
	Name         string   `json:"name"`
	Description  string   `json:"description,omitempty"`
	Kind         string   `json:"kind"`
	ArgumentHint string   `json:"argumentHint,omitempty"`
	Aliases      []string `json:"aliases,omitempty"`
	Builtin      bool     `json:"builtin,omitempty"`
	Path         string   `json:"path,omitempty"`
	Scope        string   `json:"scope,omitempty"`
}

type ChatSetPermissionParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	Mode          string `json:"mode"`
}

type ChatSetPermissionResult struct {
	Mode    string `json:"mode"`
	Applied bool   `json:"applied"`
}

type ChatStopBackgroundParams struct {
	SessionID     string `json:"sessionId"`
	IncarnationID string `json:"incarnationId"`
	TaskID        string `json:"taskId,omitempty"`
}

type ActivityAckParams struct {
	SessionID string `json:"sessionId"`
}

type ChatAdapterWire struct {
	Harness               string   `json:"harness"`
	PermissionModes       []string `json:"permissionModes,omitempty"`
	PermissionModeControl string   `json:"permissionModeControl,omitempty"`
	Steer                 bool     `json:"steer,omitempty"`
	Questions             bool     `json:"questions,omitempty"`
	Images                bool     `json:"images,omitempty"`
	Models                bool     `json:"models,omitempty"`
	Commands              bool     `json:"commands,omitempty"`
	Instructions          bool     `json:"instructions,omitempty"`
}

type ChatAdaptersResult struct {
	Adapters []ChatAdapterWire `json:"adapters"`
}
