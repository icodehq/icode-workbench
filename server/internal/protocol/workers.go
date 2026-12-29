package protocol

import "time"

// WorkerStartParams starts a repository worker: a managed worktree plus one
// normal chat session that receives the initial prompt.
type WorkerStartParams struct {
	RepoID string `json:"repoId"`
	// WorktreeID starts the worker in an existing managed worktree instead of
	// creating a new worktree and branch. It cannot be combined with Branch or
	// BaseRef.
	WorktreeID     string `json:"worktreeId,omitempty"`
	Branch         string `json:"branch,omitempty"`
	BaseRef        string `json:"baseRef,omitempty"`
	Title          string `json:"title"`
	Prompt         string `json:"prompt"`
	Harness        string `json:"harness"`
	ProviderID     string `json:"providerId,omitempty"`
	PermissionMode string `json:"permissionMode,omitempty"`
	Model          string `json:"model,omitempty"`
}

type WorkerStartResult struct {
	Worktree WorktreeSnapshot `json:"worktree"`
	Session  SessionSnapshot  `json:"session"`
	TurnID   string           `json:"turnId"`
}

type WorkerSendParams struct {
	SessionID string `json:"sessionId"`
	Prompt    string `json:"prompt"`
}

type WorkerSendResult struct {
	Session SessionSnapshot `json:"session"`
	TurnID  string          `json:"turnId"`
}

type WorkerStopParams struct {
	SessionID string `json:"sessionId"`
}

// BotWakeParams asks a Bot chat to accept one host-initiated report turn.
// The host refuses without prompting when the chat is not live or is busy.
type BotWakeParams struct {
	BotID     string `json:"botId"`
	ChatID    string `json:"chatId"`
	Text      string `json:"text"`
	Origin    string `json:"origin,omitempty"`
	OriginRef string `json:"originRef,omitempty"`
}

type BotWakeResult struct {
	Delivered bool             `json:"delivered"`
	Reason    string           `json:"reason,omitempty"`
	TurnID    string           `json:"turnId,omitempty"`
	Session   *SessionSnapshot `json:"session,omitempty"`
}

// BotCLITokenParams is host -> API: mint a short-lived, bot-scoped token for
// the icodectl environment of one Bot chat.
type BotCLITokenParams struct {
	BotID  string `json:"botId"`
	ChatID string `json:"chatId"`
}

type BotCLITokenResult struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}
