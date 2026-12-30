import type { BotAvatarColor, BotAvatarShape } from '../client/types/bot'

/**
 * Prompt Sprite identity rules (direction A).
 *
 * A Bot carries a sprite id + a matte accent id. Legacy Bots only have
 * avatarShape/avatarColor, and old hosts omit the new fields; both resolve to
 * the same deterministic sprite + accent here and in the Go host
 * (server/internal/botavatar). Keep the hash and tables in sync.
 */

export const SPRITE_IDS = [
  'chevron', 'plus', 'query', 'at', 'glob', 'tilde',
  'hash', 'slash', 'cursor', 'brace', 'bang', 'percent',
] as const

export type SpriteId = (typeof SPRITE_IDS)[number]

export const ACCENT_IDS = ['cobalt', 'teal', 'plum', 'terracotta', 'rosewood', 'slate'] as const

export type AccentId = (typeof ACCENT_IDS)[number]

export const SPRITE_DEFAULT_ACCENT: Record<SpriteId, AccentId> = {
  chevron: 'cobalt',
  plus: 'cobalt',
  query: 'teal',
  at: 'teal',
  glob: 'plum',
  tilde: 'plum',
  hash: 'terracotta',
  slash: 'rosewood',
  cursor: 'rosewood',
  brace: 'slate',
  bang: 'terracotta',
  percent: 'slate',
}

export const ACCENT_HEX: Record<AccentId, string> = {
  cobalt: '#3D63B8',
  teal: '#1F7F77',
  plum: '#7A4E93',
  terracotta: '#B65A3C',
  rosewood: '#A84A5E',
  slate: '#4A5568',
}

export const SPRITE_LABEL: Record<SpriteId, string> = {
  chevron: 'Chevron',
  plus: 'Plus',
  query: 'Query',
  at: 'At sign',
  glob: 'Glob',
  tilde: 'Tilde',
  hash: 'Hash',
  slash: 'Slash',
  cursor: 'Cursor',
  brace: 'Brace',
  bang: 'Bang',
  percent: 'Percent',
}

export const ACCENT_LABEL: Record<AccentId, string> = {
  cobalt: 'Cobalt',
  teal: 'Teal',
  plum: 'Plum',
  terracotta: 'Terracotta',
  rosewood: 'Rosewood',
  slate: 'Slate',
}

const CREW_YANCY: BotAvatarIdentity = { sprite: 'chevron', accent: 'cobalt' }
const CREW_SCOUT: BotAvatarIdentity = { sprite: 'query', accent: 'teal' }
const CREW_NOVA: BotAvatarIdentity = { sprite: 'glob', accent: 'plum' }
const CREW_FORGE: BotAvatarIdentity = { sprite: 'hash', accent: 'terracotta' }
const CREW_VERITY: BotAvatarIdentity = { sprite: 'cursor', accent: 'rosewood' }

/** Known crew defaults: name or role hints used for legacy + new Bots. */
export const KNOWN_CREW: Record<'yancy' | 'scout' | 'nova' | 'forge' | 'verity', BotAvatarIdentity> = {
  yancy: CREW_YANCY,
  scout: CREW_SCOUT,
  nova: CREW_NOVA,
  forge: CREW_FORGE,
  verity: CREW_VERITY,
}

const ROLE_HINTS: readonly { keywords: readonly string[]; phrases?: readonly string[]; identity: BotAvatarIdentity }[] = [
  { keywords: ['coordinator', 'lead', 'manager', 'chief'], phrases: ['chief of staff'], identity: CREW_YANCY },
  { keywords: ['scout', 'recon', 'research', 'investigate', 'researcher'], identity: CREW_SCOUT },
  { keywords: ['idea', 'ideas', 'creative', 'design', 'designer', 'brainstorm'], identity: CREW_NOVA },
  { keywords: ['build', 'builder', 'implement', 'implementer', 'engineer', 'dev'], identity: CREW_FORGE },
  { keywords: ['review', 'reviewer', 'verify', 'verifier', 'qa', 'audit', 'auditor'], identity: CREW_VERITY },
]

const LEGACY_COLOR_TO_ACCENT: Record<string, AccentId> = {
  cobalt: 'cobalt',
  teal: 'teal',
  plum: 'plum',
  slate: 'slate',
  clay: 'terracotta',
  amber: 'terracotta',
  rose: 'rosewood',
  moss: 'teal',
}

const ACCENT_TO_LEGACY_COLOR: Record<AccentId, BotAvatarColor> = {
  cobalt: 'cobalt',
  teal: 'teal',
  plum: 'plum',
  terracotta: 'clay',
  rosewood: 'rose',
  slate: 'slate',
}

/** Mirror for old clients: any valid legacy shape per sprite. */
const SPRITE_TO_LEGACY_SHAPE: Record<SpriteId, BotAvatarShape> = {
  chevron: 'hex',
  plus: 'squircle',
  query: 'drop',
  at: 'orb',
  glob: 'bloom',
  tilde: 'cloud',
  hash: 'squircle',
  slash: 'drop',
  cursor: 'capsule',
  brace: 'hex',
  bang: 'capsule',
  percent: 'orb',
}

export interface BotAvatarIdentity {
  sprite: SpriteId
  accent: AccentId
}

export interface BotAvatarResolveInput {
  id?: string | null
  name?: string | null
  role?: string | null
  sprite?: string | null
  accent?: string | null
  shape?: string | null
  color?: string | null
}

const encoder = new TextEncoder()

/** FNV-1a 32-bit over UTF-8 bytes; matches Go's botavatar.Hash. */
export function fnv1a(text: string): number {
  let hash = 2166136261
  for (const byte of encoder.encode(text)) {
    hash = Math.imul(hash ^ byte, 16777619) >>> 0
  }
  return hash >>> 0
}

function pick<T>(list: readonly T[], index: number): T {
  return list[((index % list.length) + list.length) % list.length] as T
}

export function isSpriteId(value: string | null | undefined): value is SpriteId {
  return typeof value === 'string' && (SPRITE_IDS as readonly string[]).includes(value)
}

export function isAccentId(value: string | null | undefined): value is AccentId {
  return typeof value === 'string' && (ACCENT_IDS as readonly string[]).includes(value)
}

function tokens(value: string): string[] {
  return value.toLowerCase().split(/[^a-z]+/u).filter((token) => token !== '')
}

function nameMatchesCrew(name: string, key: string): boolean {
  const lower = name.trim().toLowerCase()
  if (lower === key) return true
  return tokens(lower).includes(key)
}

function roleMatches(role: string): BotAvatarIdentity | null {
  const lower = role.trim().toLowerCase()
  if (lower === '') return null
  const roleTokens = tokens(lower)
  for (const hint of ROLE_HINTS) {
    if (hint.keywords.some((keyword) => roleTokens.includes(keyword))) return hint.identity
    if (hint.phrases?.some((phrase) => lower.includes(phrase)) === true) return hint.identity
  }
  return null
}

/** Deterministic known-crew identity for name or role hints, if any. */
export function knownCrewIdentity(name: string | null | undefined, role?: string | null): BotAvatarIdentity | null {
  const trimmedName = (name ?? '').trim()
  if (trimmedName !== '') {
    for (const [key, identity] of Object.entries(KNOWN_CREW)) {
      if (nameMatchesCrew(trimmedName, key)) return identity
    }
  }
  return roleMatches(role ?? '')
}

function legacyColorAccent(color: string | null | undefined): AccentId | null {
  if (typeof color !== 'string') return null
  return LEGACY_COLOR_TO_ACCENT[color.trim().toLowerCase()] ?? null
}

/**
 * Resolve the displayed identity for a Bot or group member.
 * Precedence: stored sprite/accent (when valid) → legacy name/role hint →
 * deterministic hash of legacy shape/color + id. Never returns empty and never
 * throws on unknown input.
 */
export function resolveBotAvatar(input: BotAvatarResolveInput): BotAvatarIdentity {
  const sprite = typeof input.sprite === 'string' ? input.sprite.trim() : ''
  const accent = typeof input.accent === 'string' ? input.accent.trim() : ''
  const shape = (input.shape ?? '').trim().toLowerCase()
  const color = (input.color ?? '').trim().toLowerCase()
  const id = (input.id ?? '').trim()
  const known = knownCrewIdentity(input.name, input.role)

  let resolvedSprite: SpriteId
  if (isSpriteId(sprite)) {
    resolvedSprite = sprite
  } else if (known !== null) {
    resolvedSprite = known.sprite
  } else {
    resolvedSprite = pick(SPRITE_IDS, fnv1a(`sprite|${shape}|${color}|${id}`))
  }

  let resolvedAccent: AccentId
  if (isAccentId(accent)) {
    resolvedAccent = accent
  } else if (isSpriteId(sprite)) {
    // A stored sprite without a usable accent falls back to that sprite's default.
    resolvedAccent = SPRITE_DEFAULT_ACCENT[sprite]
  } else {
    const mapped = legacyColorAccent(color)
    if (mapped !== null) resolvedAccent = mapped
    else if (known !== null) resolvedAccent = known.accent
    else resolvedAccent = pick(ACCENT_IDS, fnv1a(`accent|${shape}|${color}|${id}`))
  }

  return { sprite: resolvedSprite, accent: resolvedAccent }
}

/**
 * Deterministic identity assigned to a new Bot that did not pick one.
 * Matches server-side botavatar.Default(name, role, id).
 */
export function defaultBotAvatar(name: string, role: string, id: string): BotAvatarIdentity {
  const known = knownCrewIdentity(name, role)
  if (known !== null) return known
  const base = id.trim() !== '' ? id.trim() : `${name.trim()}|${role.trim()}`
  return {
    sprite: pick(SPRITE_IDS, fnv1a(`sprite|new|${base}`)),
    accent: pick(ACCENT_IDS, fnv1a(`accent|new|${base}`)),
  }
}

/** Legacy shape/color to send alongside new fields so old hosts/clients degrade gracefully. */
export function legacyAvatarFor(sprite: string, accent: string): { shape: BotAvatarShape; color: BotAvatarColor } {
  const safeSprite = isSpriteId(sprite) ? sprite : 'chevron'
  const safeAccent = isAccentId(accent) ? accent : SPRITE_DEFAULT_ACCENT[safeSprite]
  return {
    shape: SPRITE_TO_LEGACY_SHAPE[safeSprite],
    color: ACCENT_TO_LEGACY_COLOR[safeAccent],
  }
}
