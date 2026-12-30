import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  ChatFileDiff,
  ChatRow,
  ChatToolRow as ChatToolItem,
  ChatTurnDiffRowData,
} from '@shared/chat/projection'

import { ChatFilePath } from '../ChatFilePath'
import { ChatToolRow } from '../tools/ChatToolRow'
import { ChatFileRow } from './ChatFileRow'
import { ChatTurnDiffRow } from './ChatTurnDiffRow'

const ROOT = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'

function fileRow(overrides: Record<string, unknown> = {}): Extract<ChatRow, { kind: 'file' }> {
  return {
    kind: 'file',
    id: 'file:a',
    path: `${ROOT}/src/a.ts`,
    displayPath: 'src/a.ts',
    absolutePath: `${ROOT}/src/a.ts`,
    changeKind: 'edited',
    diff: '-old\n+new',
    additions: 1,
    deletions: 1,
    ...overrides,
  } as Extract<ChatRow, { kind: 'file' }>
}

function toolItem(overrides: Partial<ChatToolItem> = {}): ChatToolItem {
  return {
    id: 'tool:1',
    name: 'Read',
    title: `${ROOT}/src/a.ts`,
    status: 'completed',
    output: '',
    diff: '',
    path: `${ROOT}/src/a.ts`,
    displayPath: 'src/a.ts',
    absolutePath: `${ROOT}/src/a.ts`,
    ...overrides,
  }
}

describe('ChatFilePath and file rows', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    vi.clearAllMocks()
  })

  async function render(node: ReactElement): Promise<void> {
    await act(async () => { root.render(node) })
  }

  it('splits directory and file name and shortens only the directory', async () => {
    const path = 'shared/session/chat/transcript/rows/ChatFileRow.tsx'
    await render(createElement(ChatFilePath, {
      displayPath: path,
      rawPath: `${ROOT}/${path}`,
      absolutePath: `${ROOT}/${path}`,
      maxDirectoryChars: 18,
    }))
    const element = container.querySelector<HTMLElement>('.chat-path')
    expect(element?.querySelector('.chat-path-dir')?.textContent).toBe('shared/…/rows/')
    expect(element?.querySelector('.chat-path-name')?.textContent).toBe('ChatFileRow.tsx')
    expect(element?.getAttribute('title')).toContain(path)
    expect(element?.getAttribute('title')).toContain(`${ROOT}/${path}`)
    expect(element?.getAttribute('aria-label')).toContain(path)
    expect(element?.getAttribute('aria-label')).toContain(`${ROOT}/${path}`)
    expect(element?.getAttribute('data-raw-path')).toBe(`${ROOT}/${path}`)
    expect(element?.getAttribute('data-full-path')).toBe(`${ROOT}/${path}`)
  })

  it('renders a single edit row with relative display, raw attributes, and full tooltip', async () => {
    await render(createElement(ChatFileRow, { row: fileRow() }))
    const card = container.querySelector<HTMLElement>('.chat-file')
    const path = card?.querySelector<HTMLElement>('.chat-file-path')
    expect(path?.querySelector('.chat-path-dir')?.textContent).toBe('src/')
    expect(path?.querySelector('.chat-path-name')?.textContent).toBe('a.ts')
    expect(path?.getAttribute('data-raw-path')).toBe(`${ROOT}/src/a.ts`)
    expect(path?.getAttribute('title')).toBe(`src/a.ts\n${ROOT}/src/a.ts`)
    const summary = card?.querySelector<HTMLButtonElement>('.chat-file-head')
    expect(summary?.getAttribute('aria-label'))
      .toBe(`Show diff: src/a.ts (${ROOT}/src/a.ts)`)
    expect(summary?.textContent).toContain('a.ts')
    expect(summary?.textContent).not.toContain('/home/olive')
    expect(summary?.textContent).toContain('+1')
    expect(summary?.textContent).toContain('−1')
    expect(card?.querySelector('.chat-disclosure-chevron')).not.toBeNull()
    expect(path?.getAttribute('data-outside-workspace')).toBeNull()
  })

  it('formats both sides of a rename and keeps their raw paths', async () => {
    const oldRaw = `${ROOT}/src/old.ts`
    const newRaw = `${ROOT}/src/new.ts`
    await render(createElement(ChatFileRow, {
      row: fileRow({
        id: 'file:rename',
        path: newRaw,
        oldPath: oldRaw,
        displayPath: 'src/new.ts',
        displayOldPath: 'src/old.ts',
        absolutePath: newRaw,
        absoluteOldPath: oldRaw,
        changeKind: 'renamed',
      }),
    }))
    const oldPath = container.querySelector<HTMLElement>('.chat-file-old')
    expect(oldPath?.classList.contains('chat-path-old')).toBe(true)
    expect(oldPath?.querySelector('.chat-path-dir')?.textContent).toBe('src/')
    expect(oldPath?.querySelector('.chat-path-name')?.textContent).toBe('old.ts')
    expect(oldPath?.getAttribute('data-raw-path')).toBe(oldRaw)
    const newPath = container.querySelector<HTMLElement>('.chat-file-path')
    expect(newPath?.querySelector('.chat-path-name')?.textContent).toBe('new.ts')
    expect(newPath?.getAttribute('data-raw-path')).toBe(newRaw)
    expect(container.querySelector('.chat-file-arrow')?.textContent).toBe('→')
    const summary = container.querySelector<HTMLButtonElement>('.chat-file-head')
    expect(summary?.getAttribute('aria-label')).toContain(`src/old.ts (${oldRaw})`)
    expect(summary?.getAttribute('aria-label')).toContain(`src/new.ts (${newRaw})`)
  })

  it('renders outside-workspace paths with a marker and a readable fallback', async () => {
    const raw = '/home/olive/Desktop/notes/plan.md'
    await render(createElement(ChatFileRow, {
      row: fileRow({
        path: raw,
        displayPath: '~/Desktop/notes/plan.md',
        absolutePath: raw,
        outsideWorkspace: true,
      }),
    }))
    const path = container.querySelector<HTMLElement>('.chat-file-path')
    expect(path?.querySelector('.chat-path-dir')?.textContent).toBe('~/Desktop/notes/')
    expect(path?.querySelector('.chat-path-name')?.textContent).toBe('plan.md')
    expect(path?.getAttribute('data-outside-workspace')).toBe('true')
    const badge = path?.querySelector<HTMLElement>('.chat-path-outside')
    expect(badge?.textContent).toBe('outside')
    expect(badge?.getAttribute('aria-label')).toBe('Outside workspace')
    expect(path?.getAttribute('title')).toBe(`~/Desktop/notes/plan.md\n${raw}`)
  })

  it('falls back to a shortened tail path when the root is missing', async () => {
    const raw = `${ROOT}/shared/session/rows/ChatFileRow.tsx`
    await render(createElement(ChatFileRow, {
      row: fileRow({
        path: raw,
        displayPath: '…/session/rows/ChatFileRow.tsx',
        absolutePath: raw,
      }),
    }))
    const path = container.querySelector<HTMLElement>('.chat-file-path')
    expect(path?.querySelector('.chat-path-dir')?.textContent).toBe('…/session/rows/')
    expect(path?.querySelector('.chat-path-name')?.textContent).toBe('ChatFileRow.tsx')
    expect(path?.getAttribute('data-outside-workspace')).toBeNull()
    expect(path?.getAttribute('title')).toContain(raw)
    expect(container.querySelector('.chat-file-head')?.textContent).not.toContain('/home/olive')
  })

  it('renders the turn diff rollup with relative paths, rename, and raw attributes', async () => {
    const files: ChatFileDiff[] = [
      {
        id: 'file:a',
        path: `${ROOT}/src/a.ts`,
        displayPath: 'src/a.ts',
        absolutePath: `${ROOT}/src/a.ts`,
        changeKind: 'edited',
        diff: '-old\n+new',
        additions: 1,
        deletions: 1,
      },
      {
        id: 'file:r',
        path: `${ROOT}/src/new.ts`,
        oldPath: `${ROOT}/src/old.ts`,
        displayPath: 'src/new.ts',
        displayOldPath: 'src/old.ts',
        absolutePath: `${ROOT}/src/new.ts`,
        absoluteOldPath: `${ROOT}/src/old.ts`,
        changeKind: 'renamed',
        diff: '-a\n+b',
        additions: 1,
        deletions: 1,
      },
      {
        id: 'file:outside',
        path: '/tmp/notes.md',
        displayPath: '…/tmp/notes.md',
        absolutePath: '/tmp/notes.md',
        outsideWorkspace: true,
        changeKind: 'edited',
        diff: '-x\n+y',
        additions: 1,
        deletions: 1,
      },
    ]
    const row: ChatTurnDiffRowData = {
      kind: 'turn-diff',
      id: 'turn-diff:trn_1',
      files,
      additions: 3,
      deletions: 3,
    }
    await render(createElement(ChatTurnDiffRow, { row }))
    const items = [...container.querySelectorAll<HTMLElement>('.chat-turn-diff-file')]
    expect(items).toHaveLength(3)
    expect(items[0]?.getAttribute('data-turn-diff-path')).toBe(`${ROOT}/src/a.ts`)
    expect(items[0]?.querySelector('.file-path .chat-path-dir')?.textContent).toBe('src/')
    expect(items[0]?.querySelector('.file-path .chat-path-name')?.textContent).toBe('a.ts')
    expect(items[0]?.querySelector('.file-path')?.getAttribute('title'))
      .toBe(`src/a.ts\n${ROOT}/src/a.ts`)
    expect(items[1]?.querySelector('.chat-file-old .chat-path-name')?.textContent).toBe('old.ts')
    expect(items[1]?.querySelector('.file-path .chat-path-name')?.textContent).toBe('new.ts')
    expect(items[2]?.querySelector('.chat-path-outside')).not.toBeNull()
    expect(items[2]?.querySelector('.file-path .chat-path-name')?.textContent).toBe('notes.md')
    expect(items[0]?.querySelector('.chat-diff-stats')?.textContent).toContain('+1')
    expect(items[0]?.querySelector('.chat-disclosure-chevron')).not.toBeNull()
    const toggle = items[0]?.querySelector<HTMLButtonElement>('.chat-turn-diff-row')
    expect(toggle?.getAttribute('aria-label')).toBe(`Show diff: src/a.ts (${ROOT}/src/a.ts)`)
    expect(container.querySelector('.chat-turn-diff')?.textContent).not.toContain('/home/olive')
    await act(async () => {
      toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(items[0]?.querySelector('.chat-diff-line.add')?.textContent).toContain('new')
  })

  it('formats path-like tool targets and leaves command targets unformatted', async () => {
    await render(createElement(ChatToolRow, { item: toolItem() }))
    expect(container.querySelector('.chat-tool-target.chat-path')).not.toBeNull()
    expect(container.querySelector('.chat-tool-target .chat-path-dir')?.textContent).toBe('src/')
    expect(container.querySelector('.chat-tool-target .chat-path-name')?.textContent).toBe('a.ts')
    expect(container.querySelector<HTMLElement>('.chat-tool-target')?.getAttribute('title'))
      .toBe(`src/a.ts\n${ROOT}/src/a.ts`)
    expect(container.querySelector<HTMLElement>('.chat-tool-target')?.getAttribute('aria-label'))
      .toBe(`src/a.ts (${ROOT}/src/a.ts)`)

    await render(createElement(ChatToolRow, {
      item: toolItem({
        id: 'tool:bash',
        name: 'Bash',
        title: `cat ${ROOT}/src/a.ts`,
        path: '',
        displayPath: undefined,
        absolutePath: undefined,
      }),
    }))
    expect(container.querySelector('.chat-path')).toBeNull()
    expect(container.querySelector('.chat-tool-target')?.textContent).toBe(`cat ${ROOT}/src/a.ts`)
    expect(container.querySelector('.chat-tool-target')?.getAttribute('title')).toBe(`cat ${ROOT}/src/a.ts`)

    await render(createElement(ChatToolRow, {
      item: toolItem({
        id: 'tool:edit',
        name: 'Edit',
        status: 'running',
        title: `${ROOT}/src/a.ts`,
        path: `${ROOT}/src/a.ts`,
        diff: '-old\n+new',
      }),
    }))
    const summary = container.querySelector<HTMLButtonElement>('.chat-tool-summary')
    expect(summary?.getAttribute('aria-label')).toBe(`Editing: src/a.ts (${ROOT}/src/a.ts)`)
    expect(container.querySelector('.chat-tool-target .chat-path-name')?.textContent).toBe('a.ts')
  })
})
