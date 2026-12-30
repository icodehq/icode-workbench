package protocol

import "time"

// GroupWorkspaceSnapshot is one shared Bot group room workspace on a host.
type GroupWorkspaceSnapshot struct {
	GroupID       string    `json:"groupId"`
	Name          string    `json:"name"`
	Folder        string    `json:"folder"`
	WorkspacePath string    `json:"workspacePath"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

type GroupWorkspaceCreateParams struct {
	GroupID string `json:"groupId"`
	Name    string `json:"name"`
	Folder  string `json:"folder"`
}

type GroupWorkspaceDeleteParams struct {
	GroupID string `json:"groupId"`
}

// GroupMemberSessionParams ensures the dedicated seat session for one room
// member. When the room workspace exists on this host the seat runs in the
// shared room folder; otherwise it runs in the bot's own workspace.
type GroupMemberSessionParams struct {
	GroupID  string `json:"groupId"`
	BotID    string `json:"botId"`
	Title    string `json:"title"`
	RoomName string `json:"roomName,omitempty"`
	Resume   *bool  `json:"resume,omitempty"`
}

type GroupMemberCloseParams struct {
	GroupID string `json:"groupId"`
	BotID   string `json:"botId"`
	// KeepHistory stops the seat but keeps its session row so old turns stay
	// readable as history. Deleting a room closes seats without it.
	KeepHistory bool `json:"keepHistory,omitempty"`
}

type GroupMemberCloseResult struct {
	Removed int `json:"removed"`
}

type GroupMemberTurnFilesParams struct {
	GroupID   string `json:"groupId"`
	SessionID string `json:"sessionId"`
	TurnID    string `json:"turnId"`
}

type GroupTurnFile struct {
	Path   string `json:"path"`
	Change string `json:"change"`
}

type GroupMemberTurnFilesResult struct {
	Files []GroupTurnFile `json:"files"`
}

// GroupFileListParams lists one page of a directory inside a group room's
// shared workspace. Path is relative to the room workspace root.
type GroupFileListParams struct {
	GroupID      string `json:"groupId"`
	Path         string `json:"path,omitempty"`
	Offset       int    `json:"offset,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	HideIgnored  bool   `json:"hideIgnored,omitempty"`
	HideDotfiles bool   `json:"hideDotfiles,omitempty"`
	Sort         string `json:"sort,omitempty"`
	Direction    string `json:"direction,omitempty"`
	Revision     string `json:"revision,omitempty"`
}

type GroupFileReadParams struct {
	GroupID string `json:"groupId"`
	Path    string `json:"path"`
}

type GroupFilePreviewParams struct {
	GroupID string `json:"groupId"`
	Path    string `json:"path"`
}

// GroupFileStatParams reads one path's metadata inside a room workspace.
type GroupFileStatParams struct {
	GroupID string `json:"groupId"`
	Path    string `json:"path"`
}

// GroupFileRangeParams reads one bounded byte window inside a room workspace.
type GroupFileRangeParams struct {
	GroupID string `json:"groupId"`
	Path    string `json:"path"`
	Offset  int64  `json:"offset"`
	Length  int64  `json:"length"`
}

// GroupAttachmentUploadParams stages one pasted image inside a room's shared
// workspace on its host. DataB64 is the raw image file.
type GroupAttachmentUploadParams struct {
	GroupID string `json:"groupId"`
	Name    string `json:"name"`
	Mime    string `json:"mime"`
	DataB64 string `json:"dataB64"`
}

// GroupAttachmentUploadResult describes the staged file. Path is relative to
// the room workspace and slash-separated.
type GroupAttachmentUploadResult struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name"`
	Mime         string `json:"mime"`
	Size         int64  `json:"size"`
	Path         string `json:"path"`
}

type GroupAttachmentDeleteParams struct {
	GroupID      string `json:"groupId"`
	AttachmentID string `json:"attachmentId"`
	Path         string `json:"path"`
}

type GroupAttachmentDeleteResult struct {
	OK bool `json:"ok"`
}
