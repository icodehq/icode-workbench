import type { ChatPermissionMode } from './session'

/** Legacy avatar shape kept for old hosts/clients and schema compatibility. */
export type BotAvatarShape =
  | 'orb'
  | 'squircle'
  | 'hex'
  | 'drop'
  | 'cloud'
  | 'capsule'
  | 'ghost'
  | 'bloom'

/** Legacy avatar color kept for old hosts/clients and schema compatibility. */
export type BotAvatarColor =
  | 'ink'
  | 'graphite'
  | 'slate'
  | 'cobalt'
  | 'teal'
  | 'moss'
  | 'amber'
  | 'clay'
  | 'rose'
  | 'plum'

/** Prompt Sprite id (see shared/bot/identity.ts). Optional for old hosts. */
export type BotAvatarSprite = string
/** Matte accent id (cobalt/teal/plum/terracotta/rosewood/slate). */
export type BotAvatarAccent = string

export interface BotManageBots {
  enabled: boolean
  maxSubBots: number
  maxDepth: number
}

export interface BotLineage {
  hostId: string
  botId: string
}

export interface BotAuditEntry {
  id: string
  actorHostId: string
  actorBotId: string
  actorChatId: string
  action: string
  targetHostId: string
  targetBotId: string
  targetGroupId: string
  detail?: Record<string, unknown>
  createdAt: string
}

export interface Bot {
  id: string
  name: string
  role: string
  /** Legacy fields. New clients render avatarSprite/avatarAccent. */
  avatarShape: BotAvatarShape
  avatarColor: BotAvatarColor
  avatarSprite?: BotAvatarSprite
  avatarAccent?: BotAvatarAccent
  harness: string
  providerId: string
  permissionMode: ChatPermissionMode
  model: string
  instructions: string
  workspacePath: string
  workspaceManaged: boolean
  coordinatorApprovals?: boolean
  /** Owner-granted capability for a supervisor Bot to recruit and coordinate Bots. */
  manageBots?: BotManageBots
  /** Present for a Bot recruited by a supervisor Bot. */
  createdBy?: BotLineage
  createdAt: string
  updatedAt: string
}

export interface BotList {
  bots: Bot[]
  workspaceRoot: string
}

export interface BotCreateInput {
  name: string
  role?: string
  avatarSprite?: BotAvatarSprite
  avatarAccent?: BotAvatarAccent
  /** Legacy fallback so old hosts still receive a valid avatar. */
  avatarShape?: BotAvatarShape
  avatarColor?: BotAvatarColor
  harness: string
  providerId?: string
  permissionMode?: ChatPermissionMode
  model?: string
  instructions?: string
  workspacePath?: string
  coordinatorApprovals?: boolean
}

export type BotUpdateInput = Partial<Omit<BotCreateInput, 'name'>> & {
  name?: string
  /** Owner-only capability and quotas for supervisor Bots. */
  manageBots?: BotManageBots
  /** Acknowledges archiving active chats and starting a new Home chat on a harness switch. */
  confirmHarnessSwitch?: boolean
}
