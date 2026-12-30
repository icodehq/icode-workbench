import type { ChatPermissionMode } from './session'

export type BotAvatarShape =
  | 'orb'
  | 'squircle'
  | 'hex'
  | 'drop'
  | 'cloud'
  | 'capsule'
  | 'ghost'
  | 'bloom'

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

export const BOT_AVATAR_SHAPES: readonly { id: BotAvatarShape; label: string }[] = [
  { id: 'orb', label: 'Orb' },
  { id: 'squircle', label: 'Squircle' },
  { id: 'hex', label: 'Hex' },
  { id: 'drop', label: 'Drop' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'capsule', label: 'Capsule' },
  { id: 'ghost', label: 'Ghost' },
  { id: 'bloom', label: 'Bloom' },
]

export const BOT_AVATAR_COLORS: readonly { id: BotAvatarColor; label: string }[] = [
  { id: 'ink', label: 'Ink' },
  { id: 'graphite', label: 'Graphite' },
  { id: 'slate', label: 'Slate' },
  { id: 'cobalt', label: 'Cobalt' },
  { id: 'teal', label: 'Teal' },
  { id: 'moss', label: 'Moss' },
  { id: 'amber', label: 'Amber' },
  { id: 'clay', label: 'Clay' },
  { id: 'rose', label: 'Rose' },
  { id: 'plum', label: 'Plum' },
]

export interface Bot {
  id: string
  name: string
  role: string
  avatarShape: BotAvatarShape
  avatarColor: BotAvatarColor
  harness: string
  providerId: string
  permissionMode: ChatPermissionMode
  model: string
  instructions: string
  workspacePath: string
  workspaceManaged: boolean
  coordinatorApprovals?: boolean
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
  /** Acknowledges archiving active chats and starting a new Home chat on a harness switch. */
  confirmHarnessSwitch?: boolean
}
