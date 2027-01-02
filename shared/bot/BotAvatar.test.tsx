import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotAvatar, BotAvatarPicker } from './BotAvatar'
import { BotGroupFaces, type BotGroupFaceMember } from './BotGroupFaces'
import { ACCENT_HEX, ACCENT_IDS, SPRITE_IDS, resolveBotAvatar } from './identity'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function render(node: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root?.render(node) })
  return container
}

function member(index: number, overrides: Partial<BotGroupFaceMember> = {}): BotGroupFaceMember {
  const keys = ['yancy', 'scout', 'nova', 'forge', 'verity']
  const name = keys[index % keys.length] ?? 'Yancy'
  return {
    id: `gmem_${index}`,
    botId: `bot_${name}`,
    name,
    role: 'Member',
    avatarShape: 'orb',
    avatarColor: 'ink',
    ...overrides,
  }
}

describe('BotAvatar', () => {
  it('renders the compact and full art variants with the same identity', async () => {
    const compact = await render(createElement(BotAvatar, { sprite: 'at', accent: 'teal', variant: 'compact' }))
    const compactAvatar = compact.querySelector<HTMLElement>('.bot-avatar')
    const compactHtml = compactAvatar?.innerHTML ?? ''
    const compactVariant = compactAvatar?.dataset.variant
    expect(compactAvatar?.className).toContain('bot-sprite-compact')
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null

    const full = await render(createElement(BotAvatar, { sprite: 'at', accent: 'teal', variant: 'full' }))
    const avatar = full.querySelector<HTMLElement>('.bot-avatar')
    const fullHtml = avatar?.innerHTML ?? ''
    expect(avatar?.dataset.sprite).toBe('at')
    expect(avatar?.dataset.accent).toBe('teal')
    expect(avatar?.dataset.variant).toBe('full')
    expect(avatar?.className).toContain('bot-sprite-full')
    expect(avatar?.style.getPropertyValue('--sprite-accent')).toBe(ACCENT_HEX.teal)
    expect(fullHtml).not.toBe(compactHtml)
    expect(compactVariant).toBe('compact')
    expect(compactHtml).toContain('bot-sprite-eye')
  })

  it('ships 12 sprites × full/compact, each with two capsule eyes and no baked text', async () => {
    for (const sprite of SPRITE_IDS) {
      for (const variant of ['compact', 'full'] as const) {
        await act(async () => { root?.unmount() })
        root = null
        container?.remove()
        container = null
        const host = await render(createElement(BotAvatar, { sprite, accent: 'cobalt', variant }))
        const eyes = host.querySelectorAll('.bot-sprite-eye')
        expect(eyes.length, `${sprite}-${variant}`).toBe(2)
        const svg = host.querySelector('svg')
        expect(svg?.getAttribute('viewBox')).toBe(variant === 'full' ? '0 0 128 128' : '0 0 64 64')
        expect(host.querySelector('text')).toBeNull()
        expect(host.querySelector('image')).toBeNull()
      }
    }
  })

  it('falls back deterministically on invalid sprite/accent and maps legacy fields', async () => {
    const bogus = await render(createElement(BotAvatar, { sprite: 'nope', accent: 'neon' }))
    const el = bogus.querySelector<HTMLElement>('.bot-avatar')
    expect(SPRITE_IDS).toContain(el?.dataset.sprite)
    expect(ACCENT_IDS).toContain(el?.dataset.accent)
  })

  it('resolves old bots without sprite fields by name and legacy color', async () => {
    const host = await render(createElement(BotAvatar, {
      shape: 'orb', color: 'teal', name: 'Scout', seed: 'bot_scout',
    }))
    const el = host.querySelector<HTMLElement>('.bot-avatar')
    expect(el?.dataset.sprite).toBe('query')
    expect(el?.dataset.accent).toBe('teal')
  })

  it('never fades or restyles by status: no state class, no opacity, stable eyes', async () => {
    const host = await render(createElement(BotAvatar, {
      sprite: 'hash', accent: 'terracotta', variant: 'compact', className: 'bot-row-avatar',
    }))
    const el = host.querySelector<HTMLElement>('.bot-avatar')
    expect(el?.style.opacity).toBe('')
    expect(el?.className).not.toMatch(/is-(stopped|working|needs|idle)/u)
    // The sprite root carries only identity data attributes.
    expect([...(el?.attributes ?? [])].map((attr) => attr.name).sort()).toEqual([
      'aria-hidden', 'class', 'data-accent', 'data-sprite', 'data-variant', 'style',
    ])
    expect(resolveBotAvatar({ sprite: 'hash', accent: 'terracotta' })).toEqual({ sprite: 'hash', accent: 'terracotta' })
  })
})

describe('BotAvatarPicker', () => {
  it('is a flat single-layer picker with 112px full preview, 12 sprites and 6 accents', async () => {
    const onChange = vi.fn()
    const host = await render(createElement(BotAvatarPicker, { sprite: 'chevron', accent: 'cobalt', onChange }))
    const preview = host.querySelector<HTMLElement>('.bot-avatar-picker-preview-art')
    expect(preview?.dataset.variant).toBe('full')
    expect(preview?.dataset.sprite).toBe('chevron')
    const radios = host.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    expect(radios.length).toBe(SPRITE_IDS.length + ACCENT_IDS.length)
    const spriteRadio = host.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Chevron"]')
    expect(spriteRadio?.getAttribute('aria-checked')).toBe('true')
    const accentRadio = host.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Cobalt"]')
    expect(accentRadio?.getAttribute('aria-checked')).toBe('true')
    // No nested popover/dialog layers.
    expect(host.querySelector('[role="dialog"], [role="listbox"], [popover]')).toBeNull()
  })

  it('selects sprites and accents through the same onChange contract', async () => {
    const onChange = vi.fn()
    const host = await render(createElement(BotAvatarPicker, { sprite: 'chevron', accent: 'cobalt', onChange }))
    const at = host.querySelector<HTMLButtonElement>('[role="radio"][aria-label="At sign"]')
    await act(async () => { at?.click() })
    expect(onChange).toHaveBeenLastCalledWith({ sprite: 'at', accent: 'cobalt' })
    const plum = host.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Plum"]')
    await act(async () => { plum?.click() })
    expect(onChange).toHaveBeenLastCalledWith({ sprite: 'chevron', accent: 'plum' })
  })

  it('moves selection with arrow keys inside a radiogroup', async () => {
    const onChange = vi.fn()
    const host = await render(createElement(BotAvatarPicker, { sprite: 'chevron', accent: 'cobalt', onChange }))
    const grid = host.querySelector<HTMLDivElement>('.bot-avatar-picker-grid')
    expect(grid).not.toBeNull()
    await act(async () => {
      grid?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(onChange).toHaveBeenLastCalledWith({ sprite: SPRITE_IDS[1], accent: 'cobalt' })
    await act(async () => {
      grid?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(onChange).toHaveBeenLastCalledWith({ sprite: SPRITE_IDS[SPRITE_IDS.length - 1], accent: 'cobalt' })
  })

  it('disables every radio while saving', async () => {
    const host = await render(createElement(BotAvatarPicker, { sprite: 'chevron', accent: 'cobalt', onChange: vi.fn(), disabled: true }))
    for (const radio of host.querySelectorAll<HTMLButtonElement>('[role="radio"]')) {
      expect(radio.disabled).toBe(true)
    }
  })
})

describe('BotGroupFaces', () => {
  it.each([
    [0, 0, null],
    [1, 1, null],
    [2, 2, null],
    [3, 3, null],
    [5, 3, '+2'],
  ])('renders %i members as %i overlapping faces with %s', async (count, faces, more) => {
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    const members = Array.from({ length: count }, (_, index) => member(index))
    const host = await render(createElement(BotGroupFaces, { members }))
    const facesHost = host.querySelector('.group-faces')
    expect(facesHost?.getAttribute('role')).toBe('img')
    expect(facesHost?.querySelectorAll('.group-faces-brace').length).toBe(0)
    expect(facesHost?.querySelectorAll('.group-faces-avatar').length).toBe(faces)
    expect(facesHost?.querySelector('.group-faces-more')?.textContent ?? null).toBe(more)
    expect(facesHost?.classList.contains('is-empty')).toBe(count === 0)
    const label = facesHost?.getAttribute('aria-label') ?? ''
    if (count === 0) {
      expect(label).toBe('Group chat')
    } else {
      expect(label).toContain(members[0]!.name)
      if (more !== null) expect(label).toContain(more)
    }
  })

  it('renders compact member sprites resolved from legacy fields and supports the large header size', async () => {
    const host = await render(createElement(BotGroupFaces, {
      members: [member(0), member(1), member(2)],
      large: true,
    }))
    const facesHost = host.querySelector('.group-faces')
    expect(facesHost?.classList.contains('group-faces-lg')).toBe(true)
    expect(facesHost?.getAttribute('aria-label')).toBe('yancy, scout, nova')
    const avatars = [...(facesHost?.querySelectorAll<HTMLElement>('.group-faces-avatar') ?? [])]
    expect(avatars.map((el) => el.dataset.variant)).toEqual(['compact', 'compact', 'compact'])
    expect(avatars.map((el) => el.dataset.sprite)).toEqual(['chevron', 'query', 'glob'])
    // Overlapping cluster: every face is absolutely placed inside the shared slot.
    expect(avatars.every((el) => el.style.position === '' && el.style.left !== '')).toBe(true)
  })

  it('uses the shared 24px-slot small variant for dense lists', async () => {
    const host = await render(createElement(BotGroupFaces, {
      members: [member(0), member(1), member(2), member(3)],
      className: 'group-faces-sm',
    }))
    const facesHost = host.querySelector('.group-faces')
    expect(facesHost?.classList.contains('group-faces-sm')).toBe(true)
    expect(facesHost?.querySelector('.group-faces-more')?.textContent).toBe('+1')
  })
})
