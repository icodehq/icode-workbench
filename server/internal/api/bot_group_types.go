package api

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// BotGroupCommand is the command a post carries (currently /compact). A
// command post is a root request whose turns run the command instead of
// reading room history.
type BotGroupCommand struct {
	Name         string `json:"name"`
	Instructions string `json:"instructions,omitempty"`
}

func encodeBotGroupCommand(command *BotGroupCommand) string {
	if command == nil || strings.TrimSpace(command.Name) == "" {
		return ""
	}
	data, err := json.Marshal(command)
	if err != nil {
		return ""
	}
	return string(data)
}

func decodeBotGroupCommand(raw string) *BotGroupCommand {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var command BotGroupCommand
	if err := json.Unmarshal([]byte(raw), &command); err != nil {
		return nil
	}
	command.Name = strings.TrimSpace(command.Name)
	if command.Name == "" {
		return nil
	}
	return &command
}

// BotGroupFrozenTurnSnapshot is the journal snapshot captured when a turn
// reached a terminal state, so history stays readable after its seat session
// is closed or unreachable. Truncated marks a partial snapshot.
type BotGroupFrozenTurnSnapshot struct {
	Turn      *protocol.ChatTurnSnapshot  `json:"turn,omitempty"`
	Items     []protocol.ChatItemSnapshot `json:"items,omitempty"`
	Truncated bool                        `json:"truncated,omitempty"`
}

const (
	groupReplyModeBot      = "bot"
	groupReplyModeAll      = "all"
	groupReplyModeMentions = "mentions"

	groupTriggerMention        = "mention"
	groupTriggerEveryone       = "everyone"
	groupTriggerDefaultReplier = "default_replier"
	groupTriggerAll            = "all"
	groupTriggerWorkerReport   = "worker_report"
)

// BotGroupReplyMode says who answers an owner post that mentions nobody.
// `bot` is the room's default replier (Coordinator); a removed replier falls
// back to `mentions`.
type BotGroupReplyMode struct {
	Kind  string `json:"kind"`
	BotID string `json:"botId,omitempty"`
}

// encodeGroupReplyMode stores the mode as JSON; an empty string decodes to
// mentions so pre-v8 rows never wake a bot unexpectedly.
func encodeGroupReplyMode(mode BotGroupReplyMode) string {
	switch mode.Kind {
	case groupReplyModeBot:
		if strings.TrimSpace(mode.BotID) == "" {
			return ""
		}
		data, err := json.Marshal(BotGroupReplyMode{Kind: groupReplyModeBot, BotID: strings.TrimSpace(mode.BotID)})
		if err != nil {
			return ""
		}
		return string(data)
	case groupReplyModeAll:
		return `{"kind":"all"}`
	case groupReplyModeMentions:
		return `{"kind":"mentions"}`
	default:
		return ""
	}
}

func decodeGroupReplyMode(raw string) BotGroupReplyMode {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return BotGroupReplyMode{Kind: groupReplyModeMentions}
	}
	var mode BotGroupReplyMode
	if err := json.Unmarshal([]byte(raw), &mode); err != nil {
		return BotGroupReplyMode{Kind: groupReplyModeMentions}
	}
	switch strings.TrimSpace(mode.Kind) {
	case groupReplyModeBot:
		botID := strings.TrimSpace(mode.BotID)
		if botID == "" {
			return BotGroupReplyMode{Kind: groupReplyModeMentions}
		}
		return BotGroupReplyMode{Kind: groupReplyModeBot, BotID: botID}
	case groupReplyModeAll:
		return BotGroupReplyMode{Kind: groupReplyModeAll}
	default:
		return BotGroupReplyMode{Kind: groupReplyModeMentions}
	}
}

// BotGroupWorkerSnapshot is one background repository worker owned by a room
// member. Member rows use activeWorkers; turn cards use the linked worker set.
type BotGroupWorkerSnapshot struct {
	ID           string     `json:"id"`
	Title        string     `json:"title"`
	Status       string     `json:"status"`
	Branch       string     `json:"branch,omitempty"`
	Placement    string     `json:"placement,omitempty"`
	WorktreeID   string     `json:"worktreeId,omitempty"`
	WorktreePath string     `json:"worktreePath,omitempty"`
	SessionID    string     `json:"sessionId,omitempty"`
	HostID       string     `json:"hostId,omitempty"`
	RepoID       string     `json:"repoId,omitempty"`
	BotHostID    string     `json:"botHostId,omitempty"`
	BotID        string     `json:"botId,omitempty"`
	Error        string     `json:"error,omitempty"`
	Report       string     `json:"report,omitempty"`
	CreatedAt    time.Time  `json:"createdAt,omitempty"`
	UpdatedAt    time.Time  `json:"updatedAt,omitempty"`
	EndedAt      *time.Time `json:"endedAt,omitempty"`
}

// BotGroupMemberSnapshot is one active room member plus live presence.
type BotGroupMemberSnapshot struct {
	ID                string                   `json:"id"`
	BotHostID         string                   `json:"botHostId"`
	BotID             string                   `json:"botId"`
	Name              string                   `json:"name"`
	Role              string                   `json:"role"`
	AvatarShape       string                   `json:"avatarShape"`
	AvatarColor       string                   `json:"avatarColor"`
	AvatarSprite      string                   `json:"avatarSprite,omitempty"`
	AvatarAccent      string                   `json:"avatarAccent,omitempty"`
	SessionID         string                   `json:"sessionId,omitempty"`
	StoppedThroughSeq int64                    `json:"stoppedThroughSequence,omitempty"`
	HostName          string                   `json:"hostName"`
	HostOnline        bool                     `json:"hostOnline"`
	Presence          string                   `json:"presence"`
	ActiveTurnID      string                   `json:"activeTurnId,omitempty"`
	ActiveWorkers     []BotGroupWorkerSnapshot `json:"activeWorkers,omitempty"`
	JoinedAt          time.Time                `json:"joinedAt"`
}

// BotGroupReceiptSnapshot is one durable approval/answer receipt line.
type BotGroupReceiptSnapshot struct {
	ID         string    `json:"id"`
	PostID     string    `json:"postId"`
	TurnID     string    `json:"turnId"`
	RequestID  string    `json:"requestId"`
	Kind       string    `json:"kind"`
	MemberName string    `json:"memberName"`
	Detail     string    `json:"detail"`
	Decision   string    `json:"decision"`
	Actor      string    `json:"actor"`
	CreatedAt  time.Time `json:"createdAt"`
}

// BotGroupTurnSnapshot is one member turn under a post. operationId is the
// seat session turn id (journal operation identity) once bound.
type BotGroupTurnSnapshot struct {
	ID               string                   `json:"id"`
	PostID           string                   `json:"postId"`
	GroupID          string                   `json:"groupId"`
	MemberID         string                   `json:"memberId"`
	MemberName       string                   `json:"memberName"`
	MemberRole       string                   `json:"memberRole"`
	AvatarShape      string                   `json:"avatarShape"`
	AvatarColor      string                   `json:"avatarColor"`
	AvatarSprite     string                   `json:"avatarSprite,omitempty"`
	AvatarAccent     string                   `json:"avatarAccent,omitempty"`
	ParentTurnID     string                   `json:"parentTurnId,omitempty"`
	ParentMemberName string                   `json:"parentMemberName,omitempty"`
	Handoff          bool                     `json:"handoff,omitempty"`
	Depth            int                      `json:"depth"`
	Attempt          int                      `json:"attempt"`
	Status           string                   `json:"status"`
	TriggerKind      string                   `json:"triggerKind"`
	DispatchID       string                   `json:"dispatchId,omitempty"`
	Workers          []BotGroupWorkerSnapshot `json:"workers,omitempty"`
	SessionID        string                   `json:"sessionId,omitempty"`
	OperationID      string                   `json:"operationId,omitempty"`
	HostTurnID       string                   `json:"hostTurnId,omitempty"`
	ReplyText        string                   `json:"replyText,omitempty"`
	StreamingText    string                   `json:"streamingText,omitempty"`
	HandoffTo        []string                 `json:"handoffTo,omitempty"`
	Error            string                   `json:"error,omitempty"`
	PendingRequest   *WorkerPendingRequest    `json:"pendingRequest,omitempty"`
	Outcome          string                   `json:"outcome,omitempty"`
	DurationMs       int64                    `json:"durationMs,omitempty"`
	QueueText        string                   `json:"queueText,omitempty"`
	SteeredInto      string                   `json:"steeredInto,omitempty"`
	QueueRemoved     bool                     `json:"queueRemoved,omitempty"`
	Paused           bool                     `json:"paused,omitempty"`
	MemberRemoved    bool                     `json:"memberRemoved,omitempty"`
	CreatedAt        time.Time                `json:"createdAt"`
	StartedAt        *time.Time               `json:"startedAt,omitempty"`
	EndedAt          *time.Time               `json:"endedAt,omitempty"`
	UpdatedAt        time.Time                `json:"updatedAt"`
}

// BotGroupAttachmentSnapshot is one image attached to an owner post. Path is
// relative to the room workspace on its host.
type BotGroupAttachmentSnapshot struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Mime      string    `json:"mime"`
	Size      int64     `json:"size"`
	Path      string    `json:"path"`
	CreatedAt time.Time `json:"createdAt"`
}

// BotGroupPostAuthorSnapshot identifies a Bot that authored a room post.
// Owner posts omit it.
type BotGroupPostAuthorSnapshot struct {
	Kind   string `json:"kind"`
	HostID string `json:"hostId"`
	BotID  string `json:"botId"`
	Name   string `json:"name"`
}

// BotGroupPostSnapshot is one room post with its turns and receipts.
type BotGroupPostSnapshot struct {
	ID      string                      `json:"id"`
	GroupID string                      `json:"groupId"`
	Seq     int64                       `json:"seq"`
	Text    string                      `json:"text"`
	Author  *BotGroupPostAuthorSnapshot `json:"author,omitempty"`
	// Unasked is true when the post reached no bot (for example an
	// unaddressed post in "only when mentioned" mode). Always sent so the UI
	// can tell an intentionally quiet post from missing turn data.
	Unasked     bool                         `json:"unasked"`
	Command     *BotGroupCommand             `json:"command,omitempty"`
	CreatedAt   time.Time                    `json:"createdAt"`
	Attachments []BotGroupAttachmentSnapshot `json:"attachments"`
	Turns       []BotGroupTurnSnapshot       `json:"turns"`
	Receipts    []BotGroupReceiptSnapshot    `json:"receipts"`
}

// BotGroupAttachmentUpload is the composer-facing response for a staged image.
type BotGroupAttachmentUpload struct {
	AttachmentID string    `json:"attachmentId"`
	Name         string    `json:"name"`
	Mime         string    `json:"mime"`
	Size         int64     `json:"size"`
	Path         string    `json:"path"`
	CreatedAt    time.Time `json:"createdAt"`
}

// BotGroupPendingRequestSnapshot is one approval dock card candidate.
type BotGroupPendingRequestSnapshot struct {
	TurnID     string                `json:"turnId"`
	PostID     string                `json:"postId"`
	MemberID   string                `json:"memberId"`
	MemberName string                `json:"memberName"`
	SessionID  string                `json:"sessionId,omitempty"`
	Request    *WorkerPendingRequest `json:"request"`
	CreatedAt  time.Time             `json:"createdAt"`
}

// BotGroupFileEntrySnapshot is one indexed file writer attribution.
type BotGroupFileEntrySnapshot struct {
	GroupID       string    `json:"groupId"`
	MemberID      string    `json:"memberId"`
	MemberName    string    `json:"memberName"`
	WorkspaceKind string    `json:"workspaceKind"`
	HostID        string    `json:"hostId"`
	BotID         string    `json:"botId"`
	Path          string    `json:"path"`
	Change        string    `json:"change"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// BotGroupQueuedTurnSnapshot is one queued/waiting turn anywhere in the room,
// paired with its post cursor and summary so the queue dock works even when the
// owning post is outside the latest loaded page.
type BotGroupQueuedTurnSnapshot struct {
	Turn        BotGroupTurnSnapshot `json:"turn"`
	PostSeq     int64                `json:"postSeq"`
	PostSummary string               `json:"postSummary,omitempty"`
}

// BotGroupActiveTurnSnapshot is one delivering/running/waiting turn anywhere
// in the room so header and sidebar status stay complete across pages.
type BotGroupActiveTurnSnapshot struct {
	Turn    BotGroupTurnSnapshot `json:"turn"`
	PostSeq int64                `json:"postSeq"`
}

// BotGroupTranscriptPage is one seq-cursor page of room posts.
type BotGroupTranscriptPage struct {
	Posts          []BotGroupPostSnapshot `json:"posts"`
	HasEarlier     bool                   `json:"hasEarlier"`
	BeforeSequence int64                  `json:"beforeSequence,omitempty"`
}

// BotGroupTurnRowsSnapshot is the lazily loaded frozen journal for one turn.
type BotGroupTurnRowsSnapshot struct {
	TurnID string                      `json:"turnId,omitempty"`
	Frozen *BotGroupFrozenTurnSnapshot `json:"frozen"`
}

// BotGroupFileIndexSnapshot is the paginated file attribution index.
type BotGroupFileIndexSnapshot struct {
	Files   []BotGroupFileEntrySnapshot `json:"files"`
	HasMore bool                        `json:"hasMore"`
}

// BotGroupItemWorkerSnapshot is one worker attributed to a room member.
type BotGroupItemWorkerSnapshot struct {
	Worker     BotGroupWorkerSnapshot `json:"worker"`
	MemberID   string                 `json:"memberId"`
	MemberName string                 `json:"memberName"`
}

// BotGroupRecentTurnSnapshot is one recently finished turn for the Items panel.
type BotGroupRecentTurnSnapshot struct {
	Turn        BotGroupTurnSnapshot `json:"turn"`
	PostSummary string               `json:"postSummary,omitempty"`
}

// BotGroupItemsSnapshot backs the right-side Items panel without loading all
// historical posts on the client.
type BotGroupItemsSnapshot struct {
	Workers          []BotGroupItemWorkerSnapshot `json:"workers"`
	Recent           []BotGroupRecentTurnSnapshot `json:"recent"`
	WorkersTruncated bool                         `json:"workersTruncated,omitempty"`
}

// BotGroupSnapshot is the room shell plus its latest transcript page.
type BotGroupSnapshot struct {
	ID               string                           `json:"id"`
	Name             string                           `json:"name"`
	HostID           string                           `json:"hostId"`
	HostName         string                           `json:"hostName"`
	HostOnline       bool                             `json:"hostOnline"`
	Folder           string                           `json:"folder"`
	WorkspacePath    string                           `json:"workspacePath"`
	Stopped          bool                             `json:"stopped"`
	ReplyMode        BotGroupReplyMode                `json:"replyMode"`
	Revision         int                              `json:"revision"`
	LocalMemberCount int                              `json:"localMemberCount"`
	CreatedAt        time.Time                        `json:"createdAt"`
	UpdatedAt        time.Time                        `json:"updatedAt"`
	Members          []BotGroupMemberSnapshot         `json:"members"`
	Posts            []BotGroupPostSnapshot           `json:"posts"`
	HasEarlier       bool                             `json:"hasEarlier"`
	BeforeSequence   int64                            `json:"beforeSequence,omitempty"`
	PendingRequests  []BotGroupPendingRequestSnapshot `json:"pendingRequests"`
	Queue            []BotGroupQueuedTurnSnapshot     `json:"queue"`
	ActiveTurns      []BotGroupActiveTurnSnapshot     `json:"activeTurns"`
	// TranscriptVersion is a lightweight change marker covering posts, turns,
	// receipts, attachments and worker links. Shell-only polls compare it with
	// the client's copy so a lost group.changed event still converges.
	TranscriptVersion string `json:"transcriptVersion,omitempty"`
	LatestPostSeq     int64  `json:"latestPostSeq,omitempty"`
}

// BotGroupSummary is the sidebar room row.
type BotGroupSummary struct {
	ID               string                   `json:"id"`
	Name             string                   `json:"name"`
	HostID           string                   `json:"hostId"`
	HostName         string                   `json:"hostName"`
	HostOnline       bool                     `json:"hostOnline"`
	Folder           string                   `json:"folder"`
	WorkspacePath    string                   `json:"workspacePath"`
	Stopped          bool                     `json:"stopped"`
	ReplyMode        BotGroupReplyMode        `json:"replyMode"`
	Revision         int                      `json:"revision"`
	LocalMemberCount int                      `json:"localMemberCount"`
	Members          []BotGroupMemberSnapshot `json:"members"`
	WorkingCount     int                      `json:"workingCount"`
	NeedsYouCount    int                      `json:"needsYouCount"`
	CreatedAt        time.Time                `json:"createdAt"`
	UpdatedAt        time.Time                `json:"updatedAt"`
}

func groupPresence(member BotGroupMember, hostOnline bool, active *BotGroupTurn) (presence, activeTurnID string) {
	if !hostOnline {
		return "offline", ""
	}
	if active != nil {
		activeTurnID = active.ID
		if active.Status == groupTurnWaiting {
			return "needs", activeTurnID
		}
		return "working", activeTurnID
	}
	return "idle", ""
}
