import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { FileContent } from '@shared/client/types/files'

const botFilesApi = vi.hoisted(() => ({
  readBotFile: vi.fn(),
  botImagePreviewPath: vi.fn((hostId: string, botId: string, path: string, version?: string) =>
    `preview:${hostId}/${botId}/${path}:${version ?? ''}`),
}))
vi.mock('@shared/client/api/bot-files', () => botFilesApi)

vi.mock('@shared/markdown/lazy', async () => {
  const React = await import('react')
  return {
    loadMarkdownPreview: () => Promise.resolve({
      MarkdownPreview: (props: { source: string; path?: string; onOpenFile?: (target: string) => void }) => {
        const match = /\[([^\]]+)\]\(([^)]+)\)/.exec(props.source)
        if (match === null) {
          return React.createElement('div', { 'data-testid': 'markdown-preview' }, props.source)
        }
        return React.createElement(
          'div',
          { 'data-testid': 'markdown-preview' },
          React.createElement(
            'a',
            {
              href: match[2],
              onClick: (event: { preventDefault: () => void }) => {
                event.preventDefault()
                const target = match[2] ?? ''
                const base = props.path?.includes('/') ? props.path.slice(0, props.path.lastIndexOf('/')) : ''
                props.onOpenFile?.(base !== '' && !target.startsWith('/') ? `${base}/${target}` : target)
              },
            },
            match[1],
          ),
        )
      },
    }),
  }
})

vi.mock('@shared/workbench/files/CodeViewer', async () => {
  const React = await import('react')
  return {
    CodeViewer: (props: { path: string; value: string }) =>
      React.createElement('pre', { 'data-testid': 'code-viewer' }, `${props.path}\n${props.value}`),
  }
})

vi.mock('@shared/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/ui')>()
  const React = await import('react')
  return {
    ...actual,
    ImagePreview: (props: { src: string | null }) =>
      React.createElement('div', { 'data-testid': 'image-preview' }, props.src ?? ''),
  }
})

import { BotFileViewer } from './BotFileViewer'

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

function fileContent(path: string, patch: Partial<FileContent> = {}): FileContent {
  return {
    path,
    data: '',
    size: 10,
    etag: 'etag-1',
    binary: false,
    tooLarge: false,
    missingTrailingNewline: false,
    ...patch,
  }
}

async function renderViewer(props: Partial<Parameters<typeof BotFileViewer>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotFileViewer, {
      hostId: 'hst_1',
      botId: 'bot_nova',
      path: 'notes/example.ts',
      workspacePath: '/home/olive/.icode/host/hst_1/bots/bot_nova',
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

describe('BotFileViewer', () => {
  beforeEach(() => {
    botFilesApi.readBotFile.mockReset()
    botFilesApi.botImagePreviewPath.mockClear()
  })

  it('renders text files through CodeViewer and reloads on demand', async () => {
    botFilesApi.readBotFile.mockResolvedValue(fileContent('notes/example.ts', { data: 'const x = 1\n' }))
    const host = await renderViewer()
    expect(host.querySelector('[data-testid="code-viewer"]')?.textContent).toContain('const x = 1')
    expect(host.textContent).toContain('notes')
    expect(host.textContent).toContain('example.ts')
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Reload file"]')?.click() })
    await flush()
    expect(botFilesApi.readBotFile).toHaveBeenCalledTimes(2)
  })

  it('previews Markdown and toggles to source', async () => {
    botFilesApi.readBotFile.mockResolvedValue(fileContent('notes/report.md', { data: '# Report\n' }))
    const host = await renderViewer({ path: 'notes/report.md' })
    expect(host.querySelector('[data-testid="markdown-preview"]')?.textContent).toBe('# Report\n')
    const source = buttonWithText(host, 'Source')
    expect(source).toBeDefined()
    await act(async () => { source?.click() })
    expect(host.querySelector('[data-testid="code-viewer"]')?.textContent).toContain('# Report')
    expect(buttonWithText(host, 'Preview')).toBeDefined()
  })

  it('shows raster images through ImagePreview', async () => {
    botFilesApi.readBotFile.mockResolvedValue(fileContent('notes/plot.png', {
      binary: true, data: undefined, size: 1234, etag: 'img-etag',
    }))
    const host = await renderViewer({ path: 'notes/plot.png' })
    expect(botFilesApi.botImagePreviewPath).toHaveBeenCalledWith('hst_1', 'bot_nova', 'notes/plot.png', 'img-etag:0')
    expect(host.querySelector('[data-testid="image-preview"]')?.textContent).toContain('preview:hst_1/bot_nova/notes/plot.png:img-etag:0')
  })

  it('explains binary and too-large files instead of showing a body', async () => {
    botFilesApi.readBotFile.mockResolvedValue(fileContent('data.bin', { binary: true, data: undefined, size: 2048 }))
    let host = await renderViewer({ path: 'data.bin' })
    expect(host.textContent).toContain('This file can’t be previewed.')
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()

    botFilesApi.readBotFile.mockResolvedValue(fileContent('huge.txt', { tooLarge: true, data: undefined, size: 5_000_000 }))
    host = await renderViewer({ path: 'huge.txt' })
    expect(host.textContent).toContain('This file is too large to preview.')
  })

  it('shows an error with retry and recovers', async () => {
    botFilesApi.readBotFile
      .mockRejectedValueOnce(new ApiError(404, 'path_not_found', 'path not found'))
      .mockResolvedValueOnce(fileContent('notes/example.ts', { data: 'ok\n' }))
    const host = await renderViewer()
    expect(host.textContent).toContain('This file could not be opened.')
    expect(host.textContent).toContain('This file or folder no longer exists.')
    const retry = buttonWithText(host, 'Retry')
    await act(async () => { retry?.click() })
    await flush()
    expect(host.querySelector('[data-testid="code-viewer"]')?.textContent).toContain('ok')
  })
  it('reads through a custom source and shows the room folder crumb', async () => {
    const read = vi.fn(() => Promise.resolve(fileContent('notes/plan.md', { data: '# Plan\n' })))
    const previewPath = vi.fn(() => 'custom-preview')
    const host = await renderViewer({
      path: 'notes/plan.md',
      source: { key: 'group:grp_1', list: () => Promise.reject(new Error('unused')), read, previewPath },
      rootLabel: 'group-release-room',
    })
    expect(botFilesApi.readBotFile).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledWith('notes/plan.md', expect.any(AbortSignal))
    expect(host.textContent).toContain('group-release-room')
    expect(host.querySelector('[data-testid="markdown-preview"]')?.textContent).toBe('# Plan\n')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    await renderViewer({
      path: 'notes/plot.png',
      source: { key: 'group:grp_1', list: () => Promise.reject(new Error('unused')), read: () => Promise.resolve(fileContent('notes/plot.png', { binary: true, data: undefined, size: 12, etag: 'e' })), previewPath },
      rootLabel: 'group-release-room',
    })
    expect(previewPath).toHaveBeenCalledWith('notes/plot.png', 'e:0')
    expect(botFilesApi.botImagePreviewPath).not.toHaveBeenCalled()
  })

  it('streams video and audio through the media URL without reading the whole file', async () => {
    const read = vi.fn(() => Promise.reject(new Error('media must not be read as a file')))
    const mediaPath = vi.fn((path: string, version?: string) => `http://test.local/media/${path}?v=${version ?? ''}`)
    const host = await renderViewer({
      path: 'clips/demo.mp4',
      source: {
        key: 'group:grp_1',
        list: () => Promise.reject(new Error('unused')),
        read,
        previewPath: () => 'preview',
        mediaPath,
      },
    })
    expect(read).not.toHaveBeenCalled()
    expect(mediaPath).toHaveBeenCalledWith('clips/demo.mp4', '0')
    const video = host.querySelector('video')
    expect(video).not.toBeNull()
    expect(video?.getAttribute('src')).toContain('/media/clips/demo.mp4')
    expect(video?.controls).toBe(true)

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const audioHost = await renderViewer({
      path: 'clips/voice.mp3',
      source: {
        key: 'group:grp_1',
        list: () => Promise.reject(new Error('unused')),
        read,
        previewPath: () => 'preview',
        mediaPath: (path) => `http://test.local/media/${path}`,
      },
    })
    expect(botFilesApi.readBotFile).not.toHaveBeenCalled()
    expect(audioHost.querySelector('audio')).not.toBeNull()
  })

  it('resolves relative Markdown links through onOpenFile', async () => {
    botFilesApi.readBotFile.mockResolvedValue(fileContent('notes/plan.md', { data: '[Spec](spec.md)\n' }))
    const onOpenFile = vi.fn()
    const host = await renderViewer({ path: 'notes/plan.md', onOpenFile })
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="markdown-preview"] a')
    expect(link?.getAttribute('href')).toBe('spec.md')
    await act(async () => { link?.click() })
    expect(onOpenFile).toHaveBeenCalledWith('notes/spec.md')
  })

})
