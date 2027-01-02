import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupTurn } from '@shared/client/types/group'
import { BotGroupTranscript } from './BotGroupTranscript'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function turn(overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id: 'gturn_1', postId: 'gpost_1', groupId: 'grp_1', memberId: 'gmem_nova',
    memberName: 'Nova', memberRole: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink',
    depth: 0, attempt: 1, status: 'completed', triggerKind: 'mention',
    replyText: 'All done.', createdAt: '2026-12-01T10:00:00.000Z',
    startedAt: '2026-12-01T10:00:01.000Z', endedAt: '2026-12-01T10:00:13.000Z',
    updatedAt: '2026-12-01T10:00:13.000Z',
    ...overrides,
  }
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_1', hostName: 'Dev',
    hostOnline: true, folder: 'group-release-room',
    workspacePath: '/home/u/.icode/host/hst_1/bots/group-release-room',
    stopped: false, replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1,
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [{
      id: 'gmem_nova', botHostId: 'hst_1', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Dev', hostOnline: true,
      presence: 'idle', joinedAt: '2026-12-01T10:00:00.000Z',
    }],
    posts: [{
      id: 'gpost_1', groupId: 'grp_1', seq: 1,
      text: '@Nova prepare the notes',
      attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
      turns: [turn()], receipts: [],
    }],
    pendingRequests: [],
    ...overrides,
  }
}

function installScrollMocks(rowHeight = 317.375) {
  const originalRect = Element.prototype.getBoundingClientRect
  const clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
    if (this instanceof HTMLElement && this.classList.contains('chat-scroll')) {
      return {
        x: 0, y: 0, top: 0, left: 0, width: 800, height: 600, right: 800, bottom: 600,
        toJSON: () => ({}),
      } as DOMRect
    }
    if (this instanceof HTMLElement && this.classList.contains('group-virtual-row')) {
      return {
        x: 0, y: 0, top: 0, left: 0, width: 1120, height: rowHeight, right: 1120, bottom: rowHeight,
        toJSON: () => ({}),
      } as DOMRect
    }
    return originalRect.call(this)
  }
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('chat-scroll') ? 600 : 0
    },
  })
  return () => {
    Element.prototype.getBoundingClientRect = originalRect
    if (clientHeightDescriptor !== undefined) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDescriptor)
    }
  }
}

describe('BotGroupVirtualRow positioning', () => {
  it('positions virtual rows with integer rounded translateY and no will-change', async () => {
    const restore = installScrollMocks(317.375)
    const scroll = document.createElement('div')
    scroll.className = 'chat-scroll'
    document.body.appendChild(scroll)
    let scrollTop = 0
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })
    const posts = Array.from({ length: 24 }, (_, index) => ({
      id: `gpost_${index + 1}`, groupId: 'grp_1', seq: index + 1,
      text: `post ${index + 1}`, attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
      turns: [turn({ id: `gturn_${index + 1}`, postId: `gpost_${index + 1}`, replyText: `reply ${index + 1}` })],
      receipts: [],
    }))
    try {
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      await act(async () => {
        root?.render(createElement(BotGroupTranscript, {
          group: group({ posts }),
          optimisticPosts: [],
          retryingTurnId: null,
          scrollElement: scroll,
          onRetryTurn: vi.fn(),
          onStopTurn: vi.fn(),
          onReplyToTurn: vi.fn(),
          onOpenFileLink: vi.fn(),
          onRefuseFileLink: vi.fn(),
        }))
      })
      // Let the virtualizer measure the fractional row heights and recompute
      // item.start values.
      for (let tick = 0; tick < 3; tick += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
      }
      const timeline = container.querySelector<HTMLElement>('[data-group-timeline]')
      expect(timeline).not.toBeNull()
      expect(timeline?.style.height).toMatch(/^\d+(\.\d+)?px$/)
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-index]'))
      expect(rows.length).toBeGreaterThan(4)
      const offsets: number[] = []
      for (const row of rows) {
        expect(row.classList.contains('group-virtual-row')).toBe(true)
        expect(row.getAttribute('data-virtual-row')).not.toBeNull()
        expect(row.style.position).toBe('absolute')
        expect(row.style.top).toBe('0px')
        expect(row.style.left).toBe('0px')
        expect(row.style.width).toBe('100%')
        // Integer CSS pixels only: rounded translateY, never fractional, and
        // no CSS will-change/transform layer promotion.
        expect(row.style.transform).toMatch(/^translateY\(\d+px\)$/)
        const offset = Number.parseFloat(row.style.transform.replace(/^translateY\(|px\)$/g, ''))
        expect(Number.isInteger(offset)).toBe(true)
        offsets.push(offset)
      }
      expect(offsets.some((offset) => offset > 0)).toBe(true)
      expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
      // 317.375px rows round at paint time: row 1 -> 317px, row 2 -> 635px.
      const byIndex = new Map(rows.map((row) => [
        Number(row.dataset.index),
        Number.parseFloat(row.style.transform.replace(/^translateY\(|px\)$/g, '')),
      ]))
      if (byIndex.has(0) && byIndex.has(1)) expect(byIndex.get(1)).toBe(317)
      if (byIndex.has(0) && byIndex.has(2)) expect(byIndex.get(2)).toBe(635)
    } finally {
      restore()
      scroll.remove()
    }
  })

  it('keeps non-virtual fallback rows unpositioned with the same class and data attributes', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotGroupTranscript, {
        group: group(),
        optimisticPosts: [],
        retryingTurnId: null,
        onRetryTurn: vi.fn(),
        onStopTurn: vi.fn(),
        onReplyToTurn: vi.fn(),
        onOpenFileLink: vi.fn(),
        onRefuseFileLink: vi.fn(),
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.group-virtual-row'))
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.getAttribute('data-virtual-row')).not.toBeNull()
      expect(row.style.position).toBe('')
      expect(row.style.top).toBe('')
      expect(row.style.transform).toBe('')
    }
    expect(container.querySelector('[data-group-timeline]')).toBeNull()
  })

  it('keeps .group-virtual-row CSS free of layer-forcing properties', () => {
    const cssPath = [
      resolve(process.cwd(), '../../shared/bot/group.css'),
      resolve(process.cwd(), 'shared/bot/group.css'),
    ].find((candidate) => existsSync(candidate))
    expect(cssPath).toBeDefined()
    const css = readFileSync(cssPath ?? '', 'utf8')
    // Every top-level .group-virtual-row rule (not the per-kind margin rules)
    // must not force a composited layer or fractional transform.
    const rulePattern = /\.group-virtual-row\s*\{([^}]*)\}/g
    const rules = Array.from(css.matchAll(rulePattern), (match) => match[1] ?? '')
    expect(rules.length).toBeGreaterThanOrEqual(0)
    for (const body of rules) {
      expect(body).not.toMatch(/will-change|transform|filter|backdrop-filter|contain|opacity/)
    }
    expect(css).not.toMatch(/\.group-virtual-row\s*\{[^}]*will-change/)
    expect(css).not.toMatch(/\.group-virtual-row\s*\{[^}]*translateY/)
    expect(css).not.toMatch(/\.group-virtual-row\s*\{[^}]*translate3d/)
  })

  it('isolates group-row avatar sprites in their own stacking context, scoped to virtual rows', () => {
    const cssPath = [
      resolve(process.cwd(), '../../shared/bot/group.css'),
      resolve(process.cwd(), 'shared/bot/group.css'),
    ].find((candidate) => existsSync(candidate))
    expect(cssPath).toBeDefined()
    const css = readFileSync(cssPath ?? '', 'utf8')
    const rulePattern = /\.group-virtual-row\s+\.bot-avatar\s*\{([^}]*)\}/g
    const rules = Array.from(css.matchAll(rulePattern), (match) => (match[1] ?? '').trim())
    expect(rules).toHaveLength(1)
    expect(rules[0]).toBe('isolation: isolate;')
    // Group-scoped only: 1:1 session chat must not inherit this rule.
    expect(css).not.toMatch(/(^|\n)\s*\.bot-avatar\s*\{[^}]*isolation/)
  })
})
