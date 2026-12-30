package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// Kind distinguishes a terminal PTY session from a structured chat.
type Kind = hostdata.SessionKind

const (
	KindTerminal = hostdata.SessionKindTerminal
	KindChat     = hostdata.SessionKindChat
)

// ChatPermissionMode mirrors the bridge's per-chat permission choices.
type ChatPermissionMode = hostdata.ChatPermissionMode

const (
	ChatPermissionAsk         = hostdata.ChatPermissionAsk
	ChatPermissionAcceptEdits = hostdata.ChatPermissionAcceptEdits
	ChatPermissionAuto        = hostdata.ChatPermissionAuto
	ChatPermissionFullAccess  = hostdata.ChatPermissionFullAccess
)

// ChatPermissionModeControl says who applies a mode change.
type ChatPermissionModeControl string

const (
	ChatPermissionAdapter ChatPermissionModeControl = "adapter"
	ChatPermissionHost    ChatPermissionModeControl = "host"
	ChatPermissionNone    ChatPermissionModeControl = "none"
)

// ChatAdapterInfo is one bridge adapter's chat capability.
type ChatAdapterInfo struct {
	Harness               string
	PermissionModes       []ChatPermissionMode
	PermissionModeControl ChatPermissionModeControl
	Steer                 bool
	Questions             bool
	Images                bool
	Models                bool
	Commands              bool
	Instructions          bool
}

// ChatLaunchSpec is the provider launch overlay prepared by session.
// Env is sensitive; callers must never log its values.
type ChatLaunchSpec struct {
	Program string
	Args    []string
	Env     map[string]string
	Cwd     string
}

func (s ChatLaunchSpec) String() string {
	keys := make([]string, 0, len(s.Env))
	for key := range s.Env {
		keys = append(keys, key)
	}
	return fmt.Sprintf("ChatLaunchSpec{Program:%q Args:%v EnvKeys:%v Cwd:%q}",
		s.Program, s.Args, keys, s.Cwd)
}

// ChatOpenRequest opens one bridge session. It contains no host DB handles.
type ChatOpenRequest struct {
	SessionID      string
	IncarnationID  string
	WorktreePath   string
	Title          string
	Harness        string
	Launch         ChatLaunchSpec
	Model          string
	Effort         string
	PermissionMode ChatPermissionMode
	ProviderHandle string
	// Instructions is the Bot's operator instructions, appended to the
	// harness's own system prompt. Empty for worktree chats.
	Instructions string
}

// ChatTurn is one host-owned prompt.
type ChatTurn struct {
	TurnID        string
	SessionID     string
	IncarnationID string
	Prompt        string
	Attachments   []string
}

// ChatQueueItem is one host-owned waiting prompt.
// ChatCommand is one slash command or skill offered by a live agent.
type ChatCommand struct {
	Name         string   `json:"name"`
	Description  string   `json:"description,omitempty"`
	Kind         string   `json:"kind"`
	ArgumentHint string   `json:"argumentHint,omitempty"`
	Aliases      []string `json:"aliases,omitempty"`
	Builtin      bool     `json:"builtin,omitempty"`
	Path         string   `json:"path,omitempty"`
	Scope        string   `json:"scope,omitempty"`
}

type ChatQueueItem = hostdata.ChatQueueItem

// ChatAttachment is one staged chat attachment row.
type ChatAttachment = hostdata.ChatAttachment

// ChatEvent is a translated bridge event. Seq is the bridge sequence for the
// incarnation; the session assigns the durable journal ordinal.
type ChatEvent struct {
	Type   string
	TurnID string
	Seq    uint64
	// OwnerSeq is the session owner daemon's monotonic event sequence for
	// daemon-owned sessions. Zero for embedded bridge events.
	OwnerSeq int64
	Data     json.RawMessage
}

// ChatResponse answers one bridge permission or question request.
type ChatResponse struct {
	RequestID string
	Kind      string
	Decision  string
	Answers   []string
}

// ChatStreaming is the live partial assistant text.
type ChatStreaming struct {
	TurnID string
	Text   string
}

// ChatHistoryPage is the durable transcript plus live state.
type ChatHistoryPage struct {
	Turns            []hostdata.ChatTurn
	Items            []hostdata.ChatItem
	Requests         []hostdata.ChatRequest
	Streaming        *ChatStreaming
	HasMore          bool
	SupportsTaskStop bool
}

// ChatSubagentHistoryPage is one subagent's own transcript.
type ChatSubagentHistoryPage struct {
	Items   []hostdata.ChatItem
	HasMore bool
}

// PermissionModeResult reports the effective mode and whether it is live.
type PermissionModeResult struct {
	Mode    ChatPermissionMode
	Applied bool
}

// ChatBackgroundTaskStopper is implemented by chat runtimes that can stop a
// provider background task (or every live task when taskID is empty).
type ChatBackgroundTaskStopper interface {
	StopBackgroundTask(ctx context.Context, taskID string) error
}

// ChatSession is one live structured chat.
type ChatSession interface {
	ProviderHandle() string
	Prompt(ctx context.Context, turn ChatTurn) error
	Steer(ctx context.Context, turnID, text string) error
	Cancel(ctx context.Context, turnID string) error
	Respond(ctx context.Context, response ChatResponse) error
	Commands(ctx context.Context) ([]ChatCommand, error)
	SetPermissionMode(ctx context.Context, mode ChatPermissionMode) (PermissionModeResult, error)
	Close(ctx context.Context) error
	Events() <-chan ChatEvent
}

// ChatRuntime owns the bridge process and live chat runtimes.
type ChatRuntime interface {
	Start(ctx context.Context) error
	Adapters() []ChatAdapterInfo
	Open(ctx context.Context, req ChatOpenRequest) (ChatSession, error)
	Resume(ctx context.Context, req ChatOpenRequest) (ChatSession, error)
	Close(ctx context.Context) error
}

var (
	ErrChatUnavailable           = errors.New("session: chat is unavailable")
	ErrNotChatSession            = errors.New("session: session is not a chat")
	ErrChatRequestNotFound       = errors.New("session: chat request not found")
	ErrChatRequestResolved       = errors.New("session: chat request is already resolved")
	ErrChatTurnNotActive         = errors.New("session: chat turn is not active")
	ErrChatTurnActive            = errors.New("session: chat turn is already active")
	ErrBridgeExited              = errors.New("session: bridge exited")
	ErrUnsupportedPermissionMode = errors.New("session: permission mode is not supported")
	ErrChatAttachmentUnsupported = errors.New("session: chat attachments are not supported")
	ErrChatAttachmentNotFound    = errors.New("session: chat attachment not found")
	ErrBackgroundTaskUnsupported = errors.New("session: background task control is not supported")
	ErrChatAttachmentInvalid     = errors.New("session: chat attachment is invalid")
	ErrChatCommandsUnsupported   = errors.New("session: chat commands are not supported")
	ErrChatHandoffUnavailable    = errors.New("session: chat conversation cannot be handed off")
	ErrBotNotFound               = errors.New("session: bot not found")
)

func normalizeChatPermission(mode ChatPermissionMode) ChatPermissionMode {
	if mode == "" {
		return ChatPermissionFullAccess
	}
	return mode
}

func chatPermissionSupported(info ChatAdapterInfo, mode ChatPermissionMode) bool {
	for _, supported := range info.PermissionModes {
		if supported == mode {
			return true
		}
	}
	// Pi advertises no selectable modes but still runs full access.
	return len(info.PermissionModes) == 0 && mode == ChatPermissionFullAccess
}

func normalizeChatKind(kind Kind) Kind {
	if kind == KindChat {
		return KindChat
	}
	return KindTerminal
}

func validPermissionMode(mode ChatPermissionMode) bool {
	switch mode {
	case ChatPermissionAsk, ChatPermissionAcceptEdits, ChatPermissionAuto, ChatPermissionFullAccess:
		return true
	default:
		return false
	}
}
