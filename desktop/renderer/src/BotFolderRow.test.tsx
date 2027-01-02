import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotFolderRow, dropHintStyle } from './BotFolderRow'
import type { BotFolderDrag } from './use-bot-folder-drag'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function dragStub(overrides: Partial<BotFolderDrag> = {}): BotFolderDrag {
  return {
    source: null,
    dropTarget: null,
    isDraggingRow: () => false,
    rowDropHint: () => null,
    folderDropHint: () => ({ hint: null, into: false }),
    rootEndActive: false,
    beginDrag: vi.fn(),
    endDrag: vi.fn(),
    folderDragOver: vi.fn(),
    folderDragLeave: vi.fn(),
    folderDrop: vi.fn(),
    rowDragOver: vi.fn(),
    rowDragLeave: vi.fn(),
    rowDrop: vi.fn(),
    rootEndDragOver: vi.fn(),
    rootEndDragLeave: vi.fn(),
    rootEndDrop: vi.fn(),
    ...overrides,
  }
}

async function renderRow(node: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root?.render(node) })
  return container
}

describe('BotFolderRow', () => {
  it('renders a quiet single-line folder row with a compact icon tile and a menu trigger', async () => {
    const onToggle = vi.fn()
    const onOpenMenu = vi.fn()
    const host = await renderRow(createElement(BotFolderRow, {
      folder: { id: 'f1', name: 'Product', icon: '🚀', folded: false, keys: [] },
      aggregate: null,
      drag: dragStub(),
      onToggle,
      onOpenMenu,
    }))
    const row = host.querySelector<HTMLElement>('[data-folder-row="f1"]')
    expect(row?.classList.contains('bot-folder-row')).toBe(true)
    expect(row?.classList.contains('bot-row')).toBe(false)
    expect(row?.querySelector('.bot-folder-chevron')).not.toBeNull()
    expect(row?.querySelector('.bot-folder-icon')?.textContent).toContain('🚀')
    expect(row?.querySelector('.bot-row-name')?.textContent).toBe('Product')
    expect(row?.querySelector('.bot-state-row')).toBeNull()

    const toggle = row?.querySelector<HTMLButtonElement>('button[aria-expanded]')
    expect(toggle?.getAttribute('aria-label')).toBe('Product, folder')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { toggle?.click() })
    expect(onToggle).toHaveBeenCalledTimes(1)

    const menu = row?.querySelector<HTMLButtonElement>('button[aria-label="Product folder actions"]')
    expect(menu).not.toBeNull()
    await act(async () => { menu?.click() })
    expect(onOpenMenu).toHaveBeenCalledTimes(1)

    await act(async () => {
      row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 12, clientY: 18 }))
    })
    expect(onOpenMenu).toHaveBeenCalledTimes(2)
  })

  it('shows only a dot + count for a folded folder aggregate and no status word', async () => {
    const host = await renderRow(createElement(BotFolderRow, {
      folder: { id: 'f1', name: 'Mixed', folded: true, keys: ['a', 'b'] },
      aggregate: { dotTone: 'warning', count: 2 },
      drag: dragStub(),
      onToggle: vi.fn(),
      onOpenMenu: vi.fn(),
    }))
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]')
    expect(toggle?.getAttribute('aria-label')).toBe('Mixed, folder, 2 needs you')
    const aggregate = host.querySelector<HTMLElement>('[data-folder-aggregate="warning"]')
    expect(aggregate?.textContent).toBe('2')
    expect(aggregate?.querySelector('.bot-dot')?.getAttribute('data-tone')).toBe('warning')
    expect(host.textContent).not.toContain('needs you')
  })

  it('keeps the dragging and drop-target states intact', async () => {
    const drag = dragStub({
      isDraggingRow: (key) => key === 'folder:f1',
      folderDropHint: () => ({ hint: 'after', into: false }),
    })
    const host = await renderRow(createElement(BotFolderRow, {
      folder: { id: 'f1', name: 'Team', folded: false, keys: [] },
      aggregate: null,
      drag,
      onToggle: vi.fn(),
      onOpenMenu: vi.fn(),
    }))
    const row = host.querySelector<HTMLElement>('[data-folder-row="f1"]')
    expect(row?.classList.contains('opacity-50')).toBe(true)
    expect(row?.getAttribute('data-drop-hint')).toBe('after')
    expect(row?.getAttribute('draggable')).toBe('true')
    await act(async () => {
      row?.dispatchEvent(new Event('dragstart', { bubbles: true }))
    })
    expect(drag.beginDrag).toHaveBeenCalledWith(expect.anything(), { kind: 'folder', folderId: 'f1' })
  })

  it('exposes the drag drop hint style helper', () => {
    expect(dropHintStyle(null)).toBeUndefined()
    expect(dropHintStyle('before')).toMatchObject({ boxShadow: 'inset 0 2px 0 var(--ic-accent)' })
    expect(dropHintStyle('after')).toMatchObject({ boxShadow: 'inset 0 -2px 0 var(--ic-accent)' })
    expect(dropHintStyle(null, true)).toMatchObject({ boxShadow: 'inset 0 0 0 1px var(--ic-accent)' })
  })
})
