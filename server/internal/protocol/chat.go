package protocol

import (
	"encoding/json"
	"time"
)

// ChatEvent is one projected chat stream event.
type ChatEvent struct {
	SessionID string          `json:"sessionId"`
	TurnID    string          `json:"turnId,omitempty"`
	Ordinal   int64           `json:"ordinal"`
	Type      string          `json:"type"`
	Data      json.RawMessage `json:"data,omitempty"`
}

// MaxChatAttachmentBytes bounds one staged chat attachment.
const MaxChatAttachmentBytes = 3 << 20

// MaxChatStagedFileBytes bounds one file staged into the worktree for an @ reference.
const MaxChatStagedFileBytes = 8 << 20

type ChatPromptInput struct {
	Text        string   `json:"text"`
	Attachments []string `json:"attachments,omitempty"`
	// Delivery tells the host to queue the prompt when a turn is already
	// running instead of failing or starting a second turn.
	Delivery string `json:"delivery,omitempty"`
}

type SessionPromptParams struct {
	SessionID string          `json:"sessionId"`
	Input     ChatPromptInput `json:"input"`
}

type SessionPromptResult struct {
	TurnID  string `json:"turnId,omitempty"`
	QueueID string `json:"queueId,omitempty"`
	Queued  bool   `json:"queued,omitempty"`
}

type SessionCancelTurnParams struct {
	SessionID string `json:"sessionId"`
	TurnID    string `json:"turnId"`
}

type SessionRespondPermissionParams struct {
	SessionID string `json:"sessionId"`
	RequestID string `json:"requestId"`
	Decision  string `json:"decision"`
}

type SessionRespondQuestionParams struct {
	SessionID string   `json:"sessionId"`
	RequestID string   `json:"requestId"`
	Answers   []string `json:"answers"`
}

type ChatCommandSnapshot struct {
	Name         string   `json:"name"`
	Description  string   `json:"description,omitempty"`
	Kind         string   `json:"kind"`
	ArgumentHint string   `json:"argumentHint,omitempty"`
	Aliases      []string `json:"aliases,omitempty"`
	Builtin      bool     `json:"builtin,omitempty"`
	Path         string   `json:"path,omitempty"`
	Scope        string   `json:"scope,omitempty"`
}

type SessionCommandsParams struct {
	SessionID string `json:"sessionId"`
}

type SessionCommandsResult struct {
	Commands []ChatCommandSnapshot `json:"commands"`
}

type SessionHandoffTerminalParams struct {
	SessionID string `json:"sessionId"`
}

type SessionChatHistoryParams struct {
	SessionID     string `json:"sessionId"`
	BeforeOrdinal int64  `json:"beforeOrdinal,omitempty"`
	Limit         int    `json:"limit,omitempty"`
}

type SessionChatSubagentHistoryParams struct {
	SessionID     string `json:"sessionId"`
	AgentID       string `json:"agentId"`
	BeforeOrdinal int64  `json:"beforeOrdinal,omitempty"`
	Limit         int    `json:"limit,omitempty"`
}

type SessionChatSubagentHistoryResult struct {
	Items   []ChatItemSnapshot `json:"items"`
	HasMore bool               `json:"hasMore"`
}

type SessionStopBackgroundTaskParams struct {
	SessionID string `json:"sessionId"`
	TaskID    string `json:"taskId,omitempty"`
}

type ChatTurnAttachmentSnapshot struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name"`
	Mime         string `json:"mime"`
	Size         int64  `json:"size"`
}

type ChatTurnSnapshot struct {
	TurnID         string                       `json:"turnId"`
	State          string                       `json:"state"`
	Prompt         string                       `json:"prompt"`
	Attachments    []string                     `json:"attachments,omitempty"`
	AttachmentRefs []ChatTurnAttachmentSnapshot `json:"attachmentRefs,omitempty"`
	StopReason     string                       `json:"stopReason,omitempty"`
	ErrorCode      string                       `json:"errorCode,omitempty"`
	ErrorMessage   string                       `json:"errorMessage,omitempty"`
	Usage          json.RawMessage              `json:"usage,omitempty"`
	Origin         string                       `json:"origin,omitempty"`
	OriginRef      string                       `json:"originRef,omitempty"`
	StartedAt      time.Time                    `json:"startedAt"`
	EndedAt        *time.Time                   `json:"endedAt,omitempty"`
}

type ChatItemSnapshot struct {
	Ordinal   int64           `json:"ordinal"`
	TurnID    string          `json:"turnId"`
	Kind      string          `json:"kind"`
	AgentID   string          `json:"agentId,omitempty"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	CreatedAt time.Time       `json:"createdAt"`
	UpdatedAt time.Time       `json:"updatedAt"`
}

type ChatRequestSnapshot struct {
	RequestID  string          `json:"requestId"`
	TurnID     string          `json:"turnId,omitempty"`
	Kind       string          `json:"kind"`
	State      string          `json:"state"`
	Payload    json.RawMessage `json:"payload,omitempty"`
	Response   json.RawMessage `json:"response,omitempty"`
	CreatedAt  time.Time       `json:"createdAt"`
	ResolvedAt *time.Time      `json:"resolvedAt,omitempty"`
}

type ChatStreamingSnapshot struct {
	TurnID string `json:"turnId,omitempty"`
	Text   string `json:"text"`
}

type SessionChatHistoryResult struct {
	Turns            []ChatTurnSnapshot     `json:"turns"`
	Items            []ChatItemSnapshot     `json:"items"`
	Requests         []ChatRequestSnapshot  `json:"requests"`
	Streaming        *ChatStreamingSnapshot `json:"streaming,omitempty"`
	HasMore          bool                   `json:"hasMore"`
	SupportsTaskStop bool                   `json:"supportsTaskStop,omitempty"`
}

type ChatQueueItemSnapshot struct {
	QueueID     string    `json:"queueId"`
	Position    int64     `json:"position"`
	Text        string    `json:"text"`
	Attachments []string  `json:"attachments,omitempty"`
	Author      string    `json:"author,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
}

type ChatQueuePauseSnapshot struct {
	Reason string    `json:"reason"`
	At     time.Time `json:"at"`
}

type SessionQueueParams struct {
	SessionID   string   `json:"sessionId"`
	Text        string   `json:"text"`
	Attachments []string `json:"attachments,omitempty"`
	Author      string   `json:"author,omitempty"`
}

type ChatAttachmentSnapshot struct {
	AttachmentID string    `json:"attachmentId"`
	Name         string    `json:"name"`
	Mime         string    `json:"mime"`
	Size         int64     `json:"size"`
	CreatedAt    time.Time `json:"createdAt"`
}

type SessionAttachmentsListParams struct {
	SessionID string `json:"sessionId"`
}

type SessionAttachmentsListResult struct {
	Attachments []ChatAttachmentSnapshot `json:"attachments"`
}

type SessionAttachmentUploadParams struct {
	SessionID string `json:"sessionId"`
	Name      string `json:"name"`
	Mime      string `json:"mime"`
	Data      string `json:"data"`
}

type SessionAttachmentUploadResult struct {
	Attachment ChatAttachmentSnapshot `json:"attachment"`
}

// SessionAttachmentPreviewParams reads one staged image back for a thumbnail.
// The client shows the image immediately from its local copy; this path fills
// in attachments restored from the host after a reload.
type SessionAttachmentPreviewParams struct {
	SessionID    string `json:"sessionId"`
	AttachmentID string `json:"attachmentId"`
}

// SessionAttachmentPreviewResult carries one attachment's bytes as base64.
// Uploads are capped at MaxChatAttachmentBytes, so the payload fits a control message.
type SessionAttachmentPreviewResult struct {
	Mime    string `json:"mime"`
	DataB64 string `json:"dataB64"`
}

type SessionStageFileParams struct {
	SessionID string `json:"sessionId"`
	Name      string `json:"name"`
	Data      string `json:"data"`
}

type SessionStageFileResult struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Size int64  `json:"size"`
}

type SessionAttachmentDeleteParams struct {
	SessionID    string `json:"sessionId"`
	AttachmentID string `json:"attachmentId"`
}

type SessionQueueResult struct {
	QueueID string `json:"queueId"`
}

type SessionQueueListParams struct {
	SessionID string `json:"sessionId"`
}

type SessionQueueListResult struct {
	Queue []ChatQueueItemSnapshot `json:"queue"`
	Pause *ChatQueuePauseSnapshot `json:"pause,omitempty"`
}

type SessionQueuedSendParams struct {
	SessionID string `json:"sessionId"`
	QueueID   string `json:"queueId"`
}

type SessionQueuedResumeParams struct {
	SessionID string `json:"sessionId"`
}

type SessionQueuedResumeResult struct {
	Started bool `json:"started"`
}

type SessionQueuedUpdateParams struct {
	SessionID string `json:"sessionId"`
	QueueID   string `json:"queueId"`
	Text      string `json:"text"`
}

type SessionQueuedDeleteParams struct {
	SessionID string `json:"sessionId"`
	QueueID   string `json:"queueId"`
}

type SessionSteerParams struct {
	SessionID string `json:"sessionId"`
	Text      string `json:"text"`
}

type SessionSteerQueuedParams struct {
	SessionID string `json:"sessionId"`
	QueueID   string `json:"queueId"`
}

// SessionChatActivityParams appends a compact worker activity receipt (decision,
// answer, stop) to a chat transcript without running a model turn.
type SessionChatActivityParams struct {
	SessionID string          `json:"sessionId"`
	OriginRef string          `json:"originRef,omitempty"`
	Payload   json.RawMessage `json:"payload"`
}
