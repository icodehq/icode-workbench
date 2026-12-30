import { describe, expect, it } from 'vitest'
import {
  ACCENT_HEX,
  ACCENT_IDS,
  ACCENT_LABEL,
  SPRITE_DEFAULT_ACCENT,
  SPRITE_IDS,
  SPRITE_LABEL,
  defaultBotAvatar,
  fnv1a,
  knownCrewIdentity,
  legacyAvatarFor,
  resolveBotAvatar,
} from './identity'
import { SPRITE_COMPACT, SPRITE_FULL } from './sprites/generated'
import fixtureJson from './identity-vectors.json'

interface Fixture {
  resolve: { input: Record<string, string>; expected: { sprite: string; accent: string } }[]
  default: { input: { name: string; role: string; id: string }; expected: { sprite: string; accent: string } }[]
  legacy: { input: { sprite: string; accent: string }; expected: { shape: string; color: string } }[]
}

const fixture = fixtureJson as Fixture

describe('prompt sprite catalog', () => {
  it('ships 12 sprites with full and compact art, labels, accents and hex values', () => {
    expect(SPRITE_IDS).toHaveLength(12)
    expect(new Set(SPRITE_IDS).size).toBe(12)
    for (const id of SPRITE_IDS) {
      expect(typeof SPRITE_FULL[id]).toBe('function')
      expect(typeof SPRITE_COMPACT[id]).toBe('function')
      expect(SPRITE_LABEL[id]).toBeTruthy()
      expect(SPRITE_DEFAULT_ACCENT[id]).toBeDefined()
    }
    for (const accent of ACCENT_IDS) {
      expect(ACCENT_HEX[accent]).toMatch(/^#[0-9A-F]{6}$/u)
      expect(ACCENT_LABEL[accent]).toBeTruthy()
    }
  })

  it('keeps accents matte and away from semantic status hues', () => {
    expect(ACCENT_IDS).toEqual(['cobalt', 'teal', 'plum', 'terracotta', 'rosewood', 'slate'])
  })
})

describe('cross-language parity fixture', () => {
  it('matches every resolve vector', () => {
    for (const { input, expected } of fixture.resolve) {
      const got = resolveBotAvatar({
        sprite: input.storedSprite,
        accent: input.storedAccent,
        shape: input.shape,
        color: input.color,
        name: input.name,
        role: input.role,
        id: input.id,
      })
      expect(got, JSON.stringify(input)).toEqual(expected)
    }
  })

  it('matches every default vector', () => {
    for (const { input, expected } of fixture.default) {
      expect(defaultBotAvatar(input.name, input.role, input.id), JSON.stringify(input)).toEqual(expected)
    }
  })

  it('matches every legacy mirror vector', () => {
    for (const { input, expected } of fixture.legacy) {
      expect(legacyAvatarFor(input.sprite, input.accent), JSON.stringify(input)).toEqual(expected)
    }
  })
})

describe('legacy migration rules', () => {
  it('maps named crew and role hints deterministically', () => {
    expect(resolveBotAvatar({ name: 'Yancy', shape: 'orb', color: 'ink', id: 'bot_yancy' })).toEqual({ sprite: 'chevron', accent: 'cobalt' })
    expect(resolveBotAvatar({ name: 'Scout', shape: 'orb', color: 'ink', id: 'bot_scout' })).toEqual({ sprite: 'query', accent: 'teal' })
    expect(resolveBotAvatar({ name: 'Nova', shape: 'orb', color: 'ink', id: 'bot_nova' })).toEqual({ sprite: 'glob', accent: 'plum' })
    expect(resolveBotAvatar({ name: 'Forge', shape: 'orb', color: 'ink', id: 'bot_forge' })).toEqual({ sprite: 'hash', accent: 'terracotta' })
    expect(resolveBotAvatar({ name: 'Verity', shape: 'orb', color: 'ink', id: 'bot_verity' })).toEqual({ sprite: 'cursor', accent: 'rosewood' })
    expect(knownCrewIdentity('', 'Release coordinator')).toEqual({ sprite: 'chevron', accent: 'cobalt' })
    expect(knownCrewIdentity('', 'Build engineer')).toEqual({ sprite: 'hash', accent: 'terracotta' })
  })

  it('spreads identical legacy shape/color across sprites and stays stable for the same id', () => {
    const sprites = new Set<string>()
    for (let index = 0; index < 20; index += 1) {
      const first = resolveBotAvatar({ shape: 'orb', color: 'ink', name: 'Operator', id: `bot_${index}` })
      const second = resolveBotAvatar({ shape: 'orb', color: 'ink', name: 'Operator', id: `bot_${index}` })
      expect(second).toEqual(first)
      sprites.add(first.sprite)
    }
    expect(sprites.size).toBeGreaterThanOrEqual(4)
  })

  it('falls back on missing or invalid sprite/accent instead of throwing', () => {
    const got = resolveBotAvatar({ sprite: 'bogus', accent: 'bogus', shape: 'cloud', color: 'slate', name: 'X', id: 'bot_x' })
    expect(SPRITE_IDS).toContain(got.sprite)
    expect(ACCENT_IDS).toContain(got.accent)
    const empty = resolveBotAvatar({})
    expect(SPRITE_IDS).toContain(empty.sprite)
    expect(ACCENT_IDS).toContain(empty.accent)
  })

  it('honours a stored sprite even when the legacy color differs, and keeps the legacy color accent only without a stored sprite', () => {
    expect(resolveBotAvatar({ sprite: 'percent', accent: '', shape: 'orb', color: 'teal', id: 'bot_x' })).toEqual({ sprite: 'percent', accent: 'slate' })
    expect(resolveBotAvatar({ shape: 'orb', color: 'teal', name: 'Patch', id: 'bot_patch' }).accent).toBe('teal')
    expect(resolveBotAvatar({ shape: 'orb', color: 'clay', name: 'Cinder', id: 'bot_cinder' }).accent).toBe('terracotta')
  })

  it('assigns a deterministic non-empty default to new bots', () => {
    const first = defaultBotAvatar('Relay', '', 'bot_relay')
    expect(first).toEqual(defaultBotAvatar('Relay', '', 'bot_relay'))
    expect(SPRITE_IDS).toContain(first.sprite)
    expect(ACCENT_IDS).toContain(first.accent)
    expect(defaultBotAvatar('Yancy', '', 'bot_yancy')).toEqual({ sprite: 'chevron', accent: 'cobalt' })
  })

  it('mirrors any sprite/accent onto valid legacy shape/color pairs', () => {
    const shapes = ['orb', 'squircle', 'hex', 'drop', 'cloud', 'capsule', 'ghost', 'bloom']
    const colors = ['ink', 'graphite', 'slate', 'cobalt', 'teal', 'moss', 'amber', 'clay', 'rose', 'plum']
    for (const sprite of SPRITE_IDS) {
      for (const accent of ACCENT_IDS) {
        const legacy = legacyAvatarFor(sprite, accent)
        expect(shapes).toContain(legacy.shape)
        expect(colors).toContain(legacy.color)
      }
    }
  })

  it('uses FNV-1a 32-bit like the Go host', () => {
    expect(fnv1a('')).toBe(2166136261)
    expect(fnv1a('a')).toBe(0xe40c292c)
    expect(fnv1a('foobar')).toBe(0xbf9cf968)
  })
})
