package protocol

// ReviewCommentSnapshot is one message in a diff review thread.
type ReviewCommentSnapshot struct {
	ID              string `json:"id"`
	Body            string `json:"body"`
	CreatedAt       int64  `json:"createdAt"`
	UpdatedAt       int64  `json:"updatedAt"`
	SentAt          *int64 `json:"sentAt,omitempty"`
	SentToSessionID string `json:"sentToSessionId,omitempty"`
	SentToLabel     string `json:"sentToLabel,omitempty"`
}

// ReviewThreadSnapshot is one line-anchored thread in a worktree review.
type ReviewThreadSnapshot struct {
	ID         string                  `json:"id"`
	WorktreeID string                  `json:"worktreeId"`
	FilePath   string                  `json:"filePath"`
	OldPath    string                  `json:"oldPath,omitempty"`
	Side       string                  `json:"side"`
	Line       int                     `json:"line"`
	Excerpt    string                  `json:"excerpt"`
	Scope      string                  `json:"scope"`
	Comments   []ReviewCommentSnapshot `json:"comments"`
	ResolvedAt *int64                  `json:"resolvedAt,omitempty"`
	CreatedAt  int64                   `json:"createdAt"`
	UpdatedAt  int64                   `json:"updatedAt"`
}

// ReviewFileViewSnapshot records one viewed file marker.
type ReviewFileViewSnapshot struct {
	FilePath string `json:"filePath"`
	DiffHash string `json:"diffHash"`
	ViewedAt int64  `json:"viewedAt"`
}

type ReviewListParams struct {
	WorktreeID string `json:"worktreeId"`
}

type ReviewListResult struct {
	Threads []ReviewThreadSnapshot   `json:"threads"`
	Views   []ReviewFileViewSnapshot `json:"views"`
}

type ReviewCreateThreadParams struct {
	WorktreeID string `json:"worktreeId"`
	FilePath   string `json:"filePath"`
	OldPath    string `json:"oldPath,omitempty"`
	Side       string `json:"side"`
	Line       int    `json:"line"`
	Excerpt    string `json:"excerpt"`
	Scope      string `json:"scope"`
	Body       string `json:"body"`
}

type ReviewThreadResult struct {
	Thread ReviewThreadSnapshot `json:"thread"`
}

type ReviewAddCommentParams struct {
	WorktreeID string `json:"worktreeId"`
	ThreadID   string `json:"threadId"`
	Body       string `json:"body"`
}

type ReviewUpdateCommentParams struct {
	WorktreeID string `json:"worktreeId"`
	ThreadID   string `json:"threadId"`
	CommentID  string `json:"commentId"`
	Body       string `json:"body"`
}

type ReviewThreadParams struct {
	WorktreeID string `json:"worktreeId"`
	ThreadID   string `json:"threadId"`
}

type ReviewSetResolvedParams struct {
	WorktreeID string `json:"worktreeId"`
	ThreadID   string `json:"threadId"`
	Resolved   bool   `json:"resolved"`
}

type ReviewThreadDeleteResult struct {
	Deleted bool `json:"deleted"`
}

type ReviewMarkSentParams struct {
	WorktreeID string   `json:"worktreeId"`
	CommentIDs []string `json:"commentIds"`
	SessionID  string   `json:"sessionId"`
	Label      string   `json:"label"`
}

type ReviewMarkSentResult struct {
	Threads []ReviewThreadSnapshot `json:"threads"`
}

type ReviewSetViewParams struct {
	WorktreeID string `json:"worktreeId"`
	FilePath   string `json:"filePath"`
	DiffHash   string `json:"diffHash"`
	Viewed     bool   `json:"viewed"`
}

type ReviewSetViewResult struct {
	Views []ReviewFileViewSnapshot `json:"views"`
}

// SessionTerminalPromptParams asks a terminal session to accept a prompt. The
// host validates the session is an idle agent and writes the prompt through
// the PTY input lease.
type SessionTerminalPromptParams struct {
	SessionID string `json:"sessionId"`
	Text      string `json:"text"`
	Submit    *bool  `json:"submit,omitempty"`
}

type SessionTerminalPromptResult struct {
	Status    string `json:"status"`
	Pasted    bool   `json:"pasted"`
	Submitted bool   `json:"submitted"`
	Reason    string `json:"reason,omitempty"`
}
