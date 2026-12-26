import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { FileEntry, FileListing } from '@shared/client/types/files'

const botFilesApi = vi.hoisted(() => ({
  listBotFiles: vi.fn(),
  readBotFile: vi.fn(),
  botImagePreviewPath: vi.fn(),
}))
vi.mock('@shared/client/api/bot-files', () => botFilesApi)

import { BotFilesPanel } from './BotFilesPanel'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) })
}

function listing(path: string, entries: FileEntry[], truncated = false): FileListing {
  return { path, entries, truncated }
}

const rootListing = listing('', [
  { name: 'notes', path: 'notes', kind: 'directory' },
  { name: 'plan.md', path: 'plan.md', kind: 'file', size: 12 },
])
const notesListing = listing('notes', [
  { name: 'audit-pagination-rollout.md', path: 'notes/audit-pagination-rollout.md', kind: 'file', size: 30 },
])

async function renderPanel(props: Partial<Parameters<typeof BotFilesPanel>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotFilesPanel, {
      hostId: 'hst_1',
      botId: 'bot_nova',
      botName: 'Nova',
      workspacePath: '/home/olive/.icode/host/hst_1/bots/bot_nova',
      active: true,
      activePath: null,
      onOpenFile: vi.fn(),
      ...props,
    }))
  })
  await flush()
  return container
}

function buttonWithText(host: HTMLDivElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === text)
}

describe('BotFilesPanel', () => {
  beforeEach(() => {
    botFilesApi.listBotFiles.mockReset()
  })

  it('lists the workspace, expands folders on demand and opens files', async () => {
    botFilesApi.listBotFiles.mockImplementation((_hostId: string, _botId: string, path: string) =>
      Promise.resolve(path === '' ? rootListing : notesListing))
    const onOpenFile = vi.fn()
    const host = await renderPanel({ onOpenFile })
    expect(host.textContent).toContain('notes')
    expect(host.textContent).toContain('plan.md')
    expect(botFilesApi.listBotFiles).toHaveBeenCalledWith('hst_1', 'bot_nova', '', expect.objectContaining({ limit: 200 }))
    expect(host.textContent).not.toContain('audit-pagination-rollout.md')

    await act(async () => { buttonWithText(host, 'notes')?.click() })
    await flush()
    expect(botFilesApi.listBotFiles).toHaveBeenCalledWith('hst_1', 'bot_nova', 'notes', expect.anything())
    expect(host.textContent).toContain('audit-pagination-rollout.md')

    await act(async () => { buttonWithText(host, 'audit-pagination-rollout.md')?.click() })
    expect(onOpenFile).toHaveBeenCalledWith('notes/audit-pagination-rollout.md')

    // Collapsing keeps the cached folder and hides its rows.
    await act(async () => { buttonWithText(host, 'notes')?.click() })
    expect(host.textContent).not.toContain('audit-pagination-rollout.md')
  })

  it('shows the empty state for a workspace without files', async () => {
    botFilesApi.listBotFiles.mockResolvedValue(listing('', []))
    const host = await renderPanel()
    expect(host.textContent).toContain('No files yet')
    expect(host.textContent).toContain('Nova')
  })

  it('shows an error with retry when the host cannot list the workspace', async () => {
    botFilesApi.listBotFiles
      .mockRejectedValueOnce(new ApiError(404, 'path_not_found', 'path not found'))
      .mockResolvedValueOnce(rootListing)
    const host = await renderPanel()
    expect(host.textContent).toContain('This file or folder no longer exists.')
    const retry = buttonWithText(host, 'Retry')
    expect(retry).toBeDefined()
    await act(async () => { retry?.click() })
    await flush()
    expect(host.textContent).toContain('plan.md')
  })

  it('loads the next page when a directory listing is truncated', async () => {
    botFilesApi.listBotFiles
      .mockResolvedValueOnce(listing('', [{ name: 'a.md', path: 'a.md', kind: 'file' }], true))
      .mockResolvedValueOnce(listing('', [{ name: 'b.md', path: 'b.md', kind: 'file' }], false))
    const host = await renderPanel()
    expect(host.textContent).toContain('a.md')
    const loadMore = buttonWithText(host, 'Load more')
    expect(loadMore).toBeDefined()
    await act(async () => { loadMore?.click() })
    await flush()
    expect(botFilesApi.listBotFiles).toHaveBeenLastCalledWith(
      'hst_1', 'bot_nova', '', expect.objectContaining({ offset: 1, limit: 200 }),
    )
    expect(host.textContent).toContain('a.md')
    expect(host.textContent).toContain('b.md')
  })
  it('supports a custom file source, labels, writer hints, sections and refreshKey', async () => {
    const list = vi.fn((path: string) => Promise.resolve(path === ''
      ? listing('', [{ name: 'notes', path: 'notes', kind: 'file' }])
      : listing(path, [])))
    const source = {
      key: 'group:grp_1',
      list,
      read: () => Promise.reject(new Error('unused')),
      previewPath: () => '',
    }
    const host = await renderPanel({
      botName: 'Release room',
      source,
      headerLabel: 'group-release-room',
      pathLabel: '~/.icode/host/hst_1/bots/group-release-room',
      fileHint: (path) => (path === 'notes' ? 'Nova' : undefined),
      emptyTitle: 'No files yet',
      emptyBody: 'Room files appear here.',
      sections: <div data-testid="remote-section">Studio Mac · Scribe</div>,
      refreshKey: 0,
    })
    expect(botFilesApi.listBotFiles).not.toHaveBeenCalled()
    expect(host.textContent).toContain('group-release-room')
    expect(host.textContent).toContain('~/.icode/host/hst_1/bots/group-release-room')
    const row = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.title.startsWith('notes'))
    expect(row?.title).toBe('notes · Written by Nova')
    expect(row?.querySelector('.bot-tree-hint[aria-label="Nova"]')).not.toBeNull()
    expect(host.textContent).toContain('Studio Mac · Scribe')
    expect(list).toHaveBeenCalledTimes(1)

    await act(async () => {
      root?.render(createElement(BotFilesPanel, {
        hostId: 'hst_1', botId: '', botName: 'Release room',
        workspacePath: '/data/bots/group-release-room', active: true, activePath: null,
        onOpenFile: vi.fn(), source, refreshKey: 1,
      }))
    })
    await flush()
    expect(list.mock.calls.length).toBeGreaterThan(1)
  })

  it('renders extra sections even when the shared tree is empty', async () => {
    const source = {
      key: 'group:grp_1',
      list: () => Promise.resolve(listing('', [])),
      read: () => Promise.reject(new Error('unused')),
      previewPath: () => '',
    }
    const host = await renderPanel({
      source,
      emptyTitle: 'No shared files yet',
      emptyBody: 'Files members write here will appear in the tree.',
      sections: <div data-testid="remote-section">Studio Mac · Scribe</div>,
    })
    expect(host.querySelector('[data-testid="remote-section"]')).not.toBeNull()
  })

})
