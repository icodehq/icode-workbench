import type { BotAvatarColor, BotAvatarShape } from './bot'
import type { BotWorkerPendingRequest } from './worker'

export type BotGroupMemberPresence = 'idle' | 'working' | 'needs' | 'offline'

export type BotGroupTurnStatus =
  | 'queued'
  | 'waiting_host'
  | 'delivering'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface BotGroupMember {
  id: string
  botHostId: string
  botId: string
  name: string
  role: string
  avatarShape: BotAvatarShape | string
  avatarColor: BotAvatarColor | string
  sessionId?: string
  hostName: string
  hostOnline: boolean
  presence: BotGroupMemberPresence
  activeTurnId?: string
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
  parentTurnId?: string
  parentMemberName?: string
  handoff?: boolean
  depth: number
  attempt: number
  status: BotGroupTurnStatus
  triggerKind: string
  hostTurnId?: string
  replyText?: string
  error?: string
  pendingRequest?: BotWorkerPendingRequest
  createdAt: string
  startedAt?: string
  endedAt?: string
  updatedAt: string
}

export interface BotGroupPost {
  id: string
  groupId: string
  seq: number
  text: string
  handoffLimitReached: boolean
  createdAt: string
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
}

export interface BotGroupRespondInput {
  decision?: 'allow' | 'always' | 'deny'
  answers?: string[]
  reason?: string
}
