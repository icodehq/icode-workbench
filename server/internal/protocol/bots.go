package protocol

import (
	"encoding/json"
	"time"
)

const (
	DefaultBotMaxSubBots = 5
	DefaultBotMaxDepth   = 1
)

// BotManageBots is the owner-granted capability for a supervisor Bot to
// recruit and coordinate other Bots on its host.
type BotManageBots struct {
	Enabled    bool `json:"enabled"`
	MaxSubBots int  `json:"maxSubBots"`
	MaxDepth   int  `json:"maxDepth"`

	decoded       bool
	hasEnabled    bool
	hasMaxSubBots bool
	hasMaxDepth   bool
}

// DefaultBotManageBots is the effective capability for a Bot without an
// explicit setting: management off, five sub-bots, depth one.
func DefaultBotManageBots() BotManageBots {
	return BotManageBots{MaxSubBots: DefaultBotMaxSubBots, MaxDepth: DefaultBotMaxDepth}
}

// UnmarshalJSON tracks omitted fields so a partial settings PATCH keeps the
// current quotas instead of resetting them to zero.
func (m *BotManageBots) UnmarshalJSON(data []byte) error {
	var raw struct {
		Enabled    *bool `json:"enabled"`
		MaxSubBots *int  `json:"maxSubBots"`
		MaxDepth   *int  `json:"maxDepth"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	m.decoded = true
	if raw.Enabled != nil {
		m.Enabled = *raw.Enabled
		m.hasEnabled = true
	}
	if raw.MaxSubBots != nil {
		m.MaxSubBots = *raw.MaxSubBots
		m.hasMaxSubBots = true
	}
	if raw.MaxDepth != nil {
		m.MaxDepth = *raw.MaxDepth
		m.hasMaxDepth = true
	}
	return nil
}

// Resolve merges a decoded request over current. Struct literals (not decoded
// from JSON) replace the whole value.
func (m *BotManageBots) Resolve(current BotManageBots) BotManageBots {
	if m == nil {
		return current
	}
	if !m.decoded {
		return *m
	}
	out := current
	if m.hasEnabled {
		out.Enabled = m.Enabled
	}
	if m.hasMaxSubBots {
		out.MaxSubBots = m.MaxSubBots
	}
	if m.hasMaxDepth {
		out.MaxDepth = m.MaxDepth
	}
	return out
}

// BotLineage names the supervisor Bot that created another Bot.
type BotLineage struct {
	HostID string `json:"hostId"`
	BotID  string `json:"botId"`
}

// BotSnapshot is one global Bot on a host.
type BotSnapshot struct {
	ID                   string         `json:"id"`
	Name                 string         `json:"name"`
	Role                 string         `json:"role"`
	AvatarShape          string         `json:"avatarShape"`
	AvatarColor          string         `json:"avatarColor"`
	AvatarSprite         string         `json:"avatarSprite,omitempty"`
	AvatarAccent         string         `json:"avatarAccent,omitempty"`
	Harness              string         `json:"harness"`
	ProviderID           string         `json:"providerId"`
	PermissionMode       string         `json:"permissionMode"`
	Model                string         `json:"model"`
	Instructions         string         `json:"instructions"`
	WorkspacePath        string         `json:"workspacePath"`
	WorkspaceManaged     bool           `json:"workspaceManaged"`
	CoordinatorApprovals bool           `json:"coordinatorApprovals"`
	ManageBots           *BotManageBots `json:"manageBots,omitempty"`
	CreatedBy            *BotLineage    `json:"createdBy,omitempty"`
	CreatedAt            time.Time      `json:"createdAt"`
	UpdatedAt            time.Time      `json:"updatedAt"`
}

type BotListResult struct {
	Bots          []BotSnapshot `json:"bots"`
	WorkspaceRoot string        `json:"workspaceRoot"`
}

type BotIDParams struct {
	BotID string `json:"botId"`
}

type BotCreateParams struct {
	Name                 string         `json:"name"`
	Role                 string         `json:"role,omitempty"`
	AvatarShape          string         `json:"avatarShape,omitempty"`
	AvatarColor          string         `json:"avatarColor,omitempty"`
	AvatarSprite         string         `json:"avatarSprite,omitempty"`
	AvatarAccent         string         `json:"avatarAccent,omitempty"`
	Harness              string         `json:"harness"`
	ProviderID           string         `json:"providerId,omitempty"`
	PermissionMode       string         `json:"permissionMode,omitempty"`
	Model                string         `json:"model,omitempty"`
	Instructions         string         `json:"instructions,omitempty"`
	WorkspacePath        string         `json:"workspacePath,omitempty"`
	CoordinatorApprovals bool           `json:"coordinatorApprovals,omitempty"`
	ManageBots           *BotManageBots `json:"manageBots,omitempty"`
	CreatedBy            *BotLineage    `json:"createdBy,omitempty"`
}

type BotUpdateParams struct {
	BotID                string         `json:"botId"`
	Name                 *string        `json:"name,omitempty"`
	Role                 *string        `json:"role,omitempty"`
	AvatarShape          *string        `json:"avatarShape,omitempty"`
	AvatarColor          *string        `json:"avatarColor,omitempty"`
	AvatarSprite         *string        `json:"avatarSprite,omitempty"`
	AvatarAccent         *string        `json:"avatarAccent,omitempty"`
	Harness              *string        `json:"harness,omitempty"`
	ProviderID           *string        `json:"providerId,omitempty"`
	PermissionMode       *string        `json:"permissionMode,omitempty"`
	Model                *string        `json:"model,omitempty"`
	Instructions         *string        `json:"instructions,omitempty"`
	WorkspacePath        *string        `json:"workspacePath,omitempty"`
	CoordinatorApprovals *bool          `json:"coordinatorApprovals,omitempty"`
	ManageBots           *BotManageBots `json:"manageBots,omitempty"`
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
