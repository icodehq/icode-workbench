package protocol

import "time"

// BotSnapshot is one global Bot on a host.
type BotSnapshot struct {
	ID                   string    `json:"id"`
	Name                 string    `json:"name"`
	Role                 string    `json:"role"`
	AvatarShape          string    `json:"avatarShape"`
	AvatarColor          string    `json:"avatarColor"`
	AvatarSprite         string    `json:"avatarSprite,omitempty"`
	AvatarAccent         string    `json:"avatarAccent,omitempty"`
	Harness              string    `json:"harness"`
	ProviderID           string    `json:"providerId"`
	PermissionMode       string    `json:"permissionMode"`
	Model                string    `json:"model"`
	Instructions         string    `json:"instructions"`
	WorkspacePath        string    `json:"workspacePath"`
	WorkspaceManaged     bool      `json:"workspaceManaged"`
	CoordinatorApprovals bool      `json:"coordinatorApprovals"`
	CreatedAt            time.Time `json:"createdAt"`
	UpdatedAt            time.Time `json:"updatedAt"`
}

type BotListResult struct {
	Bots          []BotSnapshot `json:"bots"`
	WorkspaceRoot string        `json:"workspaceRoot"`
}

type BotIDParams struct {
	BotID string `json:"botId"`
}

type BotCreateParams struct {
	Name                 string `json:"name"`
	Role                 string `json:"role,omitempty"`
	AvatarShape          string `json:"avatarShape,omitempty"`
	AvatarColor          string `json:"avatarColor,omitempty"`
	AvatarSprite         string `json:"avatarSprite,omitempty"`
	AvatarAccent         string `json:"avatarAccent,omitempty"`
	Harness              string `json:"harness"`
	ProviderID           string `json:"providerId,omitempty"`
	PermissionMode       string `json:"permissionMode,omitempty"`
	Model                string `json:"model,omitempty"`
	Instructions         string `json:"instructions,omitempty"`
	WorkspacePath        string `json:"workspacePath,omitempty"`
	CoordinatorApprovals bool   `json:"coordinatorApprovals,omitempty"`
}

type BotUpdateParams struct {
	BotID                string  `json:"botId"`
	Name                 *string `json:"name,omitempty"`
	Role                 *string `json:"role,omitempty"`
	AvatarShape          *string `json:"avatarShape,omitempty"`
	AvatarColor          *string `json:"avatarColor,omitempty"`
	AvatarSprite         *string `json:"avatarSprite,omitempty"`
	AvatarAccent         *string `json:"avatarAccent,omitempty"`
	Harness              *string `json:"harness,omitempty"`
	ProviderID           *string `json:"providerId,omitempty"`
	PermissionMode       *string `json:"permissionMode,omitempty"`
	Model                *string `json:"model,omitempty"`
	Instructions         *string `json:"instructions,omitempty"`
	WorkspacePath        *string `json:"workspacePath,omitempty"`
	CoordinatorApprovals *bool   `json:"coordinatorApprovals,omitempty"`
	// ConfirmHarnessSwitch acknowledges archiving active Bot chats and starting
	// a new Home chat when the update changes the Bot harness.
	ConfirmHarnessSwitch bool `json:"confirmHarnessSwitch,omitempty"`
}

// BotUpdateResult is returned by bot.updateSwitch. Session is set only when a
// confirmed harness switch replaced active chats with a new Home chat.
type BotUpdateResult struct {
	Bot     BotSnapshot      `json:"bot"`
	Session *SessionSnapshot `json:"session,omitempty"`
}

type BotDeleteResult struct {
	Deleted bool `json:"deleted"`
}

type BotChatsResult struct {
	Sessions  []SessionSnapshot `json:"sessions"`
	Truncated bool              `json:"truncated"`
}
