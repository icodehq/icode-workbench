import type { BotAvatarColor, BotAvatarShape } from './bot'
import type { ChatItem, ChatTurn } from './chat'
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
  /** Per-member Stop cutoff; queued turns at or below it stay paused. */
  stoppedThroughSequence?: number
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

export interface BotGroupCommand {
  name: string
  instructions?: string
}

export interface BotGroupFrozenTurn {
  turn?: ChatTurn
  items?: ChatItem[]
  truncated?: boolean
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
  /** Seat session this turn ran in (frozen at dispatch). */
  sessionId?: string
  /** Seat session turn id / journal operation identity once bound. */
  operationId?: string
  hostTurnId?: string
  replyText?: string
  streamingText?: string
  handoffTo?: string[]
  error?: string
  pendingRequest?: BotWorkerPendingRequest
  outcome?: string
  durationMs?: number
  queueText?: string
  steeredInto?: string
  queueRemoved?: boolean
  paused?: boolean
  memberRemoved?: boolean
  /** Client-side overlay from the lazy turn rows cache; never sent in pages. */
  frozen?: BotGroupFrozenTurn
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

export interface BotGroupPostAuthor {
  kind: 'bot'
  hostId: string
  botId: string
  name: string
}

export interface BotGroupPost {
  id: string
  groupId: string
  seq: number
  text: string
  /** True when the post reached no bot, e.g. unaddressed in mentions-only mode. */
  unasked?: boolean
  /** Present when a supervisor Bot authored the post; owner posts omit it. */
  author?: BotGroupPostAuthor
  command?: BotGroupCommand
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
  sessionId?: string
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

/** One queued/waiting turn anywhere in the room, with its owning post summary. */
export interface BotGroupQueuedTurn {
  turn: BotGroupTurn
  postSeq: number
  postSummary?: string
}

/** One delivering/running/waiting turn anywhere in the room. */
export interface BotGroupActiveTurn {
  turn: BotGroupTurn
  postSeq: number
}

/** One seq-cursor page of room posts. */
export interface BotGroupTranscriptPage {
  posts: BotGroupPost[]
  hasEarlier: boolean
  beforeSequence?: number
}

export interface BotGroupTurnRowsResult {
  turnId?: string
  frozen: BotGroupFrozenTurn | null
}

export interface BotGroupFileIndex {
  files: BotGroupFileEntry[]
  hasMore: boolean
}

export interface BotGroupItemWorker {
  worker: BotGroupWorker
  memberId: string
  memberName: string
}

export interface BotGroupRecentTurn {
  turn: BotGroupTurn
  postSummary?: string
}

export interface BotGroupItems {
  workers: BotGroupItemWorker[]
  recent: BotGroupRecentTurn[]
  /** True when the server capped the room-wide worker list. */
  workersTruncated?: boolean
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
  revision?: number
  localMemberCount: number
  createdAt: string
  updatedAt: string
  members: BotGroupMember[]
  /** Latest loaded page (or the full transcript when merged by the reducer). */
  posts: BotGroupPost[]
  hasEarlier?: boolean
  beforeSequence?: number
  pendingRequests: BotGroupPendingRequestEntry[]
  queue?: BotGroupQueuedTurn[]
  activeTurns?: BotGroupActiveTurn[]
  /** Lightweight server change marker for lost-event convergence. */
  transcriptVersion?: string
  latestPostSeq?: number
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
  revision?: number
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
  expectedRevision?: number
}

export interface BotGroupRespondInput {
  decision?: 'allow' | 'always' | 'deny'
  answers?: string[]
  reason?: string
}
