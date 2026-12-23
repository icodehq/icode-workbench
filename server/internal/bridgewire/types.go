// Package bridgewire is the host-side transport for icode-bridge. It owns
// NDJSON framing and JSON-RPC correlation, not iCode session semantics.
package bridgewire

import "encoding/json"

const ProtocolVersion = 1

const MaxFrameBytes = 8 * 1024 * 1024

type PermissionMode string

const (
	PermissionAsk         PermissionMode = "ask"
	PermissionAcceptEdits PermissionMode = "accept-edits"
	PermissionAuto        PermissionMode = "auto"
	PermissionFullAccess  PermissionMode = "full-access"
)

type PermissionModeControl string

const (
	PermissionModeAdapter PermissionModeControl = "adapter"
	PermissionModeHost    PermissionModeControl = "host"
	PermissionModeNone    PermissionModeControl = "none"
)

// LaunchSpec mirrors the bridge launch payload. Env is sensitive and must
// never be logged.
type LaunchSpec struct {
	Program string            `json:"program,omitempty"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	Cwd     string            `json:"cwd"`
}

type AdapterDescription struct {
	Harness               string                `json:"harness"`
	AdapterVersion        string                `json:"adapterVersion"`
	Capabilities          Capabilities          `json:"capabilities"`
	PermissionModes       []PermissionMode      `json:"permissionModes"`
	PermissionModeControl PermissionModeControl `json:"permissionModeControl"`
}

type Capabilities struct {
	Prompt       bool `json:"prompt"`
	Steer        bool `json:"steer"`
	Cancel       bool `json:"cancel"`
	Permissions  bool `json:"permissions"`
	Questions    bool `json:"questions"`
	Images       bool `json:"images"`
	Models       bool `json:"models"`
	Resume       bool `json:"resume"`
	Usage        bool `json:"usage"`
	Compaction   bool `json:"compaction"`
	Subagents    bool `json:"subagents"`
	Commands     bool `json:"commands"`
	Instructions bool `json:"instructions,omitempty"`
}

type InitializeResult struct {
	BridgeVersion string               `json:"bridgeVersion"`
	Protocol      int                  `json:"protocol"`
	Adapters      []AdapterDescription `json:"adapters"`
}

type SessionCreateParams struct {
	SessionID      string         `json:"sessionId"`
	Harness        string         `json:"harness"`
	Title          string         `json:"title,omitempty"`
	Launch         LaunchSpec     `json:"launch"`
	Model          string         `json:"model,omitempty"`
	Effort         string         `json:"effort,omitempty"`
	PermissionMode PermissionMode `json:"permissionMode,omitempty"`
	Instructions   string         `json:"instructions,omitempty"`
}

type SessionResumeParams struct {
	SessionCreateParams
	ProviderHandle string `json:"providerHandle"`
}

type SessionCreatedResult struct {
	SessionID      string       `json:"sessionId"`
	ProviderHandle string       `json:"providerHandle,omitempty"`
	Capabilities   Capabilities `json:"capabilities"`
}

type PromptInput struct {
	Text        string   `json:"text"`
	Attachments []string `json:"attachments,omitempty"`
	Mentions    []string `json:"mentions,omitempty"`
}

// TurnSteerParams steers one active bridge turn.
type CommandsListParams struct {
	Harness   string `json:"harness"`
	SessionID string `json:"sessionId,omitempty"`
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

type CommandsListResult struct {
	Commands []CommandInfo `json:"commands"`
}

type TurnSteerParams struct {
	SessionID string      `json:"sessionId"`
	TurnID    string      `json:"turnId"`
	Input     PromptInput `json:"input"`
}

type SessionPromptParams struct {
	SessionID string      `json:"sessionId"`
	TurnID    string      `json:"turnId,omitempty"`
	Input     PromptInput `json:"input"`
}

type PromptAcceptedResult struct {
	TurnID string `json:"turnId"`
}

type TurnCancelParams struct {
	SessionID string `json:"sessionId"`
	TurnID    string `json:"turnId"`
}

type SessionCloseParams struct {
	SessionID string `json:"sessionId"`
}

type SessionStopBackgroundTaskParams struct {
	SessionID string `json:"sessionId"`
	TaskID    string `json:"taskId,omitempty"`
}

type SetPermissionModeParams struct {
	SessionID string         `json:"sessionId"`
	Mode      PermissionMode `json:"mode"`
}

type PermissionModeResult struct {
	Mode    PermissionMode `json:"mode"`
	Applied bool           `json:"applied"`
}

// Event is one bridge event notification.
type Event struct {
	SessionID string          `json:"sessionId"`
	Seq       uint64          `json:"seq"`
	Type      string          `json:"type"`
	TurnID    string          `json:"turnId,omitempty"`
	Data      json.RawMessage `json:"data,omitempty"`
}

type PermissionRequestParams struct {
	SessionID   string   `json:"sessionId"`
	RequestID   string   `json:"requestId"`
	TurnID      string   `json:"turnId,omitempty"`
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Command     string   `json:"command,omitempty"`
	Options     []string `json:"options,omitempty"`
}

type PermissionDecision struct {
	Decision string `json:"decision"`
}

type QuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type QuestionRequestParams struct {
	SessionID   string           `json:"sessionId"`
	RequestID   string           `json:"requestId"`
	TurnID      string           `json:"turnId,omitempty"`
	Question    string           `json:"question"`
	Description string           `json:"description,omitempty"`
	Options     []QuestionOption `json:"options"`
	Multiple    bool             `json:"multiple,omitempty"`
}

type QuestionAnswer struct {
	Answers []string `json:"answers"`
}

// RPCError is a JSON-RPC error returned by the bridge.
type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *RPCError) Error() string {
	if e == nil {
		return ""
	}
	return e.Message
}
