import type { BotAvatarColor, BotAvatarShape } from './bot'
import type { BotWorkerPendingRequest } from './worker'

export type BotGroupMemberPresence = 'idle' | 'working' | 'needs' | 'offline'

/**
 * Who answers an owner post that mentions nobody: one default replier (the
 * room's Coordinator), every active member, or nobody.
 */
export type BotGroupReplyMode =
  | { kind: 'bot'; botId: string }
  | { kind: 'all' }
  | { kind: 'mentions' }

export type BotGroupTurnStatus =
  | 'queued'
  | 'waiting_host'
  | 'delivering'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface BotGroupWorker {
  id: string
  title: string
  status: string
  branch?: string
  placement?: string
  worktreeId?: string
  worktreePath?: string
  sessionId?: string
  hostId?: string
  repoId?: string
  botHostId?: string
  botId?: string
  error?: string
  report?: string
  createdAt?: string
  updatedAt?: string
  endedAt?: string
}

export interface BotGroupMember {
  id: string
  botHostId: string
  botId: string
  name: string
  role: string
  avatarShape: BotAvatarShape | string
  avatarColor: BotAvatarColor | string
  avatarSprite?: string
  avatarAccent?: string
  sessionId?: string
  hostName: string
  hostOnline: boolean
  presence: BotGroupMemberPresence
  activeTurnId?: string
  activeWorkers?: BotGroupWorker[]
  joinedAt: string
}

export interface BotGroupReceipt {
  id: string
  postId: string
  turnId: string
  requestId: string
  kind: 'approval' | 'answer' | string
  memberName: string
  detail: string
  decision: string
  actor: string
  createdAt: string
}

export interface BotGroupTurn {
  id: string
  postId: string
  groupId: string
  memberId: string
  memberName: string
  memberRole: string
  avatarShape: BotAvatarShape | string
  avatarColor: BotAvatarColor | string
  avatarSprite?: string
  avatarAccent?: string
  parentTurnId?: string
  parentMemberName?: string
  handoff?: boolean
  depth: number
  attempt: number
  status: BotGroupTurnStatus
  triggerKind: string
  dispatchId?: string
  workers?: BotGroupWorker[]
  hostTurnId?: string
  replyText?: string
  streamingText?: string
  handoffTo?: string[]
  error?: string
  pendingRequest?: BotWorkerPendingRequest
  createdAt: string
  startedAt?: string
  endedAt?: string
  updatedAt: string
}

export interface BotGroupAttachment {
  id: string
  name: string
  mime: string
  size: number
  /** Workspace-relative path inside the room's shared workspace. */
  path: string
  createdAt: string
}

export interface BotGroupUploadedAttachment {
  attachmentId: string
  name: string
  mime: string
  size: number
  path: string
  createdAt: string
}

export interface BotGroupPost {
  id: string
  groupId: string
  seq: number
  text: string
  handoffLimitReached: boolean
  /** True when the post reached no bot, e.g. unaddressed in mentions-only mode. */
  unasked?: boolean
  createdAt: string
  attachments: BotGroupAttachment[]
  turns: BotGroupTurn[]
  receipts: BotGroupReceipt[]
}

export interface BotGroupPendingRequestEntry {
  turnId: string
  postId: string
  memberId: string
  memberName: string
  request: BotWorkerPendingRequest
  createdAt: string
}

export interface BotGroupFileEntry {
  groupId: string
  memberId: string
  memberName: string
  workspaceKind: 'group' | 'bot' | string
  hostId: string
  botId: string
  path: string
  change: string
  updatedAt: string
}

export interface BotGroup {
  id: string
  name: string
  hostId: string
  hostName: string
  hostOnline: boolean
  folder: string
  workspacePath: string
  stopped: boolean
  replyMode: BotGroupReplyMode
  localMemberCount: number
  createdAt: string
  updatedAt: string
  members: BotGroupMember[]
  posts: BotGroupPost[]
  pendingRequests: BotGroupPendingRequestEntry[]
  files: BotGroupFileEntry[]
}

export interface BotGroupSummary {
  id: string
  name: string
  hostId: string
  hostName: string
  hostOnline: boolean
  folder: string
  workspacePath: string
  stopped: boolean
  replyMode: BotGroupReplyMode
  localMemberCount: number
  members: BotGroupMember[]
  workingCount: number
  needsYouCount: number
  createdAt: string
  updatedAt: string
}

export interface BotGroupCreateMemberInput {
  hostId: string
  botId: string
}

export interface BotGroupCreateInput {
  name: string
  /** Bot IDs on the room host. */
  memberBotIds?: string[]
  /** Members across hosts (room host included). */
  members?: BotGroupCreateMemberInput[]
  /** Omitted defaults to the first member as the default replier. */
  replyMode?: BotGroupReplyMode
}

export interface BotGroupUpdateInput {
  name?: string
  replyMode?: BotGroupReplyMode
}

export interface BotGroupRespondInput {
  decision?: 'allow' | 'always' | 'deny'
  answers?: string[]
  reason?: string
}
