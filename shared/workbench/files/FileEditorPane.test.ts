import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OFFICE_PREVIEW_MAX_BYTES } from '@shared/client/office-kinds'
import { loadMarkdownPreview } from '@shared/markdown/lazy'
import { FileEditorPane } from '@shared/workbench/files/FileEditorPane'
import { fileBuffers } from '@shared/workbench/files/file-buffers'
import { subscribeComposerText } from '@shared/session/chat/composer/composer-injection'

// Keep pdf.js out of happy-dom; the pane only needs a presentational viewer.
vi.mock('@shared/pdf/lazy', () => ({
  loadPdfPreview: async () => ({
    PdfPreview: (props: { fileName: string }) =>
      createElement('div', { 'data-testid': 'pdf-preview' }, `PDF:${props.fileName}`),
  }),
}))

// The Office shell pulls in the renderer packages; the pane test only checks
// that the branch mounts with the mounted size/ETag.
vi.mock('@shared/office/lazy', () => ({
  loadOfficePreview: async () => ({
    OfficePreview: (props: { fileName: string; kind: string; onDownload?: () => void }) =>
      createElement(
        'div',
        { 'data-testid': 'office-preview' },
        `Office:${props.kind}:${props.fileName}`,
        props.onDownload === undefined
          ? null
          : createElement('button', { onClick: props.onDownload }, 'Mock download'),
      ),
  }),
}))

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('FileEditorPane', () => {
  let container: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>
  let conflict: boolean
  let writes: Array<Record<string, unknown>>
  let imageSize: number
  let deleted: boolean
  let fileText: string
  let fileEtag: string
  let statEtag: string
  let htmlPreviewStatus: number
  let htmlPreviewErrorCode: string
  let htmlPreviewGrants: string[]
  let htmlPreviewRevoked: string[]
  let htmlPreviewRequestedDirectories: string[]
  let htmlPreviewAuthorizedDirectories: string[]

  // The pane lazy-loads the Markdown renderer; transform it once before the
  // tests so act() does not wait on Vite's module graph.
  beforeAll(async () => {
    await loadMarkdownPreview()
  }, 30000)

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fileBuffers.resetForTests()
    conflict = false
    writes = []
    imageSize = 123
    deleted = false
    fileText = '# Demo\n'
    fileEtag = 'etag-1'
    statEtag = 'image-etag-1'
    htmlPreviewStatus = 200
    htmlPreviewErrorCode = 'path_not_found'
    htmlPreviewGrants = []
    htmlPreviewRevoked = []
    htmlPreviewRequestedDirectories = []
    htmlPreviewAuthorizedDirectories = []
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/files/stat')) {
        if (deleted) {
          return jsonResponse(404, { error: { code: 'path_not_found', message: 'not found' } })
        }
        const body = JSON.parse(String(init?.body)) as { path: string }
        return jsonResponse(200, {
          path: body.path,
          kind: 'file',
          size: imageSize,
          etag: statEtag,
        })
      }
      if (url.pathname.endsWith('/file/html-preview-grant') && (init?.method ?? 'GET') === 'POST') {
        const body = JSON.parse(String(init?.body)) as { path: string }
        htmlPreviewGrants.push(body.path)
        const grantId = `grant-${htmlPreviewGrants.length}`
        const encoded = body.path.split('/').map(encodeURIComponent).join('/')
        return jsonResponse(200, {
          grantId,
          url: `/v1/html-preview/${grantId}/${encoded}`,
          expiresAtMillis: Date.now() + 3_600_000,
        })
      }
      if (url.pathname.includes('/file/html-preview-grant/') && init?.method === 'DELETE') {
        const grantId = url.pathname.split('/').pop() ?? ''
        htmlPreviewRevoked.push(grantId)
        return jsonResponse(200, { ok: true })
      }
      if (url.pathname.startsWith('/v1/html-preview/') && init?.method === 'HEAD') {
        if (htmlPreviewStatus !== 200) {
          return jsonResponse(htmlPreviewStatus, {
            error: { code: htmlPreviewErrorCode, message: 'preview unavailable' },
          })
        }
        return new Response(null, { status: 200 })
      }
      if (url.pathname.endsWith('/requests') && (init?.method ?? 'GET') === 'GET') {
        return jsonResponse(200, { directories: [...htmlPreviewRequestedDirectories] })
      }
      if (url.pathname.endsWith('/directories') && init?.method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { path: string }
        htmlPreviewAuthorizedDirectories.push(body.path)
        htmlPreviewRequestedDirectories = htmlPreviewRequestedDirectories.filter(
          (directory) => directory !== body.path,
        )
        return jsonResponse(200, { ok: true })
      }
      if (url.pathname.endsWith('/file')) {
        const path = url.searchParams.get('path') ?? 'README.md'
        const data = path.endsWith('.svg')
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10"/></svg>'
          : fileText
        return jsonResponse(200, {
          path,
          data,
          size: data.length,
          etag: fileEtag,
          binary: false,
          tooLarge: false,
          missingTrailingNewline: false,
        })
      }
      if (url.pathname.endsWith('/git/fileAtRevision')) {
        return jsonResponse(200, {
          rev: 'HEAD',
          oid: 'abc123',
          text: '# Demo\n',
          binary: false,
          tooLarge: false,
        })
      }
      if (url.pathname.endsWith('/git/blame')) {
        return jsonResponse(200, { lines: [], truncated: false })
      }
      if (url.pathname.endsWith('/git/diff')) {
        return jsonResponse(200, { patch: '', truncated: false })
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      writes.push(body)
      if (conflict) {
        return jsonResponse(409, {
          error: {
            code: 'changed_on_disk',
            message: 'file changed on disk',
            details: { currentEtag: 'etag-2', missing: false },
          },
        })
      }
      return jsonResponse(200, { size: String(body.data ?? '').length, etag: 'etag-2' })
    })
    vi.stubGlobal('fetch', fetchMock)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    fileBuffers.resetForTests()
    Reflect.deleteProperty(window, 'icodeShell')
    vi.unstubAllGlobals()
  })

  async function render(
    path = 'notes.txt',
    props: Record<string, unknown> = {},
  ) {
    await act(async () => {
      root.render(createElement(FileEditorPane, {
        hostId: 'hst_1',
        repoId: 'repo_1',
        worktreeId: 'wt_1',
        path,
        ...props,
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  async function waitFor(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (condition()) return
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 10))
      })
    }
    throw new Error('condition was not met')
  }

  function textarea(): HTMLTextAreaElement {
    const element = document.querySelector('textarea')
    expect(element, 'plain-text editor').not.toBeNull()
    return element as HTMLTextAreaElement
  }

  function edit(value: string): void {
    const element = textarea()
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    )?.set
    act(() => {
      setter?.call(element, value)
      element.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('loads text, marks edits dirty, and saves with the read ETag', async () => {
    await render()
    expect(textarea().value).toBe('# Demo\n')
    expect(document.body.textContent).not.toContain('Unsaved')

    edit('# Changed\n')
    expect(document.body.textContent).toContain('Unsaved')

    const save = document.body.querySelector('[aria-label="Save file"]')
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      path: 'notes.txt',
      data: '# Changed\n',
      precondition: 'match',
      expectedEtag: 'etag-1',
    })
    expect(document.body.textContent).not.toContain('Unsaved')
  })

  it('offers overwrite when the file changed on disk', async () => {
    conflict = true
    await render()
    edit('# Changed\n')
    const save = document.body.querySelector('[aria-label="Save file"]')
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(document.body.textContent).toContain('File changed on disk')
    expect(document.body.textContent).toContain('Overwrite')

    conflict = false
    const overwrite = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Overwrite',
    )
    await act(async () => {
      overwrite?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(writes).toHaveLength(2)
    expect(writes[1]?.precondition).toBeUndefined()
    expect(document.body.textContent).not.toContain('File changed on disk')
  })

  it('renders raster images as a read-only preview', async () => {
    await render('assets/logo.png')
    const image = document.querySelector('img')
    expect(image).not.toBeNull()
    expect(image?.getAttribute('src')).toContain('/file/preview?path=assets%2Flogo.png')
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
  })

  it('previews images above the text-read cap but below the image cap', async () => {
    imageSize = 3 * 1024 * 1024
    await render('assets/logo.png')
    expect(document.querySelector('img')).not.toBeNull()
    expect(document.body.textContent).not.toContain('Image is too large to preview')
  })

  it('shows the image size fallback above the preview cap', async () => {
    imageSize = 4 * 1024 * 1024 + 1
    await render('assets/logo.png')
    expect(document.body.textContent).toContain('Image is too large to preview')
    expect(document.querySelector('img')).toBeNull()
  })

  it('opens PDFs in a read-only viewer without reading file bytes', async () => {
    await render('docs/spec.pdf')
    await waitFor(() => document.querySelector('[data-testid="pdf-preview"]') !== null)

    expect(document.body.textContent).toContain('PDF:docs/spec.pdf')
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Blame')).toBe(false)
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'History')).toBe(false)

    const paths = fetchMock.mock.calls.map(([input]) =>
      new URL(String(input), 'http://test.local').pathname)
    expect(paths.some((path) => path.endsWith('/files/stat'))).toBe(true)
    expect(paths.some((path) => path.endsWith('/file'))).toBe(false)
    expect(paths.some((path) => path.endsWith('/file/range'))).toBe(false)
  })

  it('reloads a PDF from stat metadata', async () => {
    await render('docs/spec.pdf')
    await waitFor(() => document.querySelector('[data-testid="pdf-preview"]') !== null)
    const statCalls = (): number => fetchMock.mock.calls.filter(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/files/stat')).length
    const before = statCalls()

    const reload = document.body.querySelector('[aria-label="Reload file"]')
    await act(async () => {
      reload?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(statCalls()).toBeGreaterThan(before)
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
  })

  it('keeps Close and hides Recreate when a PDF is deleted', async () => {
    await render('docs/spec.pdf', { onClose: () => {} })
    await waitFor(() => document.querySelector('[data-testid="pdf-preview"]') !== null)

    deleted = true
    await act(async () => {
      await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    })
    await waitFor(() => document.body.textContent?.includes('This file was deleted on disk.') === true)

    const buttonText = (): string[] =>
      Array.from(document.querySelectorAll('button')).map((button) => button.textContent ?? '')
    expect(buttonText()).toContain('Close')
    expect(buttonText()).not.toContain('Recreate')
    expect(document.querySelector('[data-testid="pdf-preview"]')).toBeNull()
  })

  it('opens Office documents in a read-only viewer without reading file bytes', async () => {
    await render('docs/spec.docx')
    await waitFor(() => document.querySelector('[data-testid="office-preview"]') !== null)

    expect(document.body.textContent).toContain('Office:docx:docs/spec.docx')
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Blame')).toBe(false)
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'History')).toBe(false)

    const paths = fetchMock.mock.calls.map(([input]) =>
      new URL(String(input), 'http://test.local').pathname)
    expect(paths.some((path) => path.endsWith('/files/stat'))).toBe(true)
    expect(paths.some((path) => path.endsWith('/file'))).toBe(false)
    expect(paths.some((path) => path.endsWith('/file/range'))).toBe(false)
  })

  it('renders video in a read-only native player without reading file bytes', async () => {
    await render('clips/demo.mp4')
    await waitFor(() => document.querySelector('video') !== null)

    const video = document.querySelector('video') as HTMLVideoElement
    expect(video.getAttribute('src')).toContain('/v1/hosts/hst_1/worktrees/wt_1/file/media?path=clips%2Fdemo.mp4')
    expect(video.getAttribute('src')).toContain('v=image-etag-1%3A0')
    expect(video.controls).toBe(true)
    expect(video.preload).toBe('metadata')
    expect(video.autoplay).toBe(false)
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Blame')).toBe(false)
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'History')).toBe(false)
    expect(document.body.textContent).not.toContain('Binary file')

    const paths = fetchMock.mock.calls.map(([input]) =>
      new URL(String(input), 'http://test.local').pathname)
    expect(paths.some((path) => path.endsWith('/files/stat'))).toBe(true)
    expect(paths.some((path) => path.endsWith('/file'))).toBe(false)
  })

  it('renders audio files as an audio player', async () => {
    await render('audio/take.mp3')
    await waitFor(() => document.querySelector('audio') !== null)
    expect(document.querySelector('video')).toBeNull()
    expect(document.querySelector('audio')?.getAttribute('src')).toContain('file/media?path=audio%2Ftake.mp3')
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
  })

  it('does not cap media previews at the image size limit', async () => {
    imageSize = 100 * 1024 * 1024
    await render('clips/large.webm')
    await waitFor(() => document.querySelector('video') !== null)
    expect(document.body.textContent).not.toContain('File is too large to preview')
  })

  it('reloads media with a new URL version', async () => {
    await render('clips/demo.mp4')
    await waitFor(() => document.querySelector('video') !== null)
    const before = document.querySelector('video')?.getAttribute('src') ?? ''
    const statCalls = (): number => fetchMock.mock.calls.filter(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/files/stat')).length
    const beforeStats = statCalls()

    const reload = document.body.querySelector('[aria-label="Reload file"]')
    await act(async () => {
      reload?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    await waitFor(() => document.querySelector('video')?.getAttribute('src') !== before)
    expect(document.querySelector('video')?.getAttribute('src')).toContain('v=image-etag-1%3A1')
    expect(statCalls()).toBeGreaterThan(beforeStats)
  })

  it('keeps Close and hides Recreate when a media file is deleted', async () => {
    await render('clips/demo.mp4', { onClose: () => {} })
    await waitFor(() => document.querySelector('video') !== null)

    deleted = true
    await act(async () => {
      await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    })
    await waitFor(() => document.body.textContent?.includes('This file was deleted on disk.') === true)

    const buttonText = (): string[] =>
      Array.from(document.querySelectorAll('button')).map((button) => button.textContent ?? '')
    expect(buttonText()).toContain('Close')
    expect(buttonText()).not.toContain('Recreate')
    expect(document.querySelector('video')).toBeNull()
  })

  it('offers binary actions when the media codec is unsupported', async () => {
    await render('clips/demo.mp4')
    await waitFor(() => document.querySelector('video') !== null)
    const video = document.querySelector('video') as HTMLVideoElement
    Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true })
    await act(async () => {
      video.dispatchEvent(new Event('error'))
    })

    expect(document.body.textContent).toContain('This media format is not supported in the preview.')
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Download')).toBe(true)
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Retry')).toBe(true)
  })

  it('shows a download fallback for Office documents above the preview cap', async () => {
    imageSize = OFFICE_PREVIEW_MAX_BYTES + 1
    await render('books/report.xlsx')

    expect(document.body.textContent).toContain('File is too large to preview')
    expect(document.querySelector('[data-testid="office-preview"]')).toBeNull()
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Download')).toBe(true)
  })

  it('reloads an Office document from stat metadata', async () => {
    await render('slides/deck.pptx')
    await waitFor(() => document.querySelector('[data-testid="office-preview"]') !== null)
    const statCalls = (): number => fetchMock.mock.calls.filter(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/files/stat')).length
    const before = statCalls()

    const reload = document.body.querySelector('[aria-label="Reload file"]')
    await act(async () => {
      reload?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(statCalls()).toBeGreaterThan(before)
    expect(document.body.querySelector('[aria-label="Save file"]')).toBeNull()
  })

  it('keeps Close and hides Recreate when an Office document is deleted', async () => {
    await render('docs/spec.docx', { onClose: () => {} })
    await waitFor(() => document.querySelector('[data-testid="office-preview"]') !== null)

    deleted = true
    await act(async () => {
      await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    })
    await waitFor(() => document.body.textContent?.includes('This file was deleted on disk.') === true)

    const buttonText = (): string[] =>
      Array.from(document.querySelectorAll('button')).map((button) => button.textContent ?? '')
    expect(buttonText()).toContain('Close')
    expect(buttonText()).not.toContain('Recreate')
    expect(document.querySelector('[data-testid="office-preview"]')).toBeNull()
  })

  it('confirms before downloading a macro-capable document', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await render('slides/macros.pptm')
    await waitFor(() => document.querySelector('[data-testid="office-preview"]') !== null)

    const mockDownload = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Mock download',
    )
    await act(async () => {
      mockDownload?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(document.body.textContent).toContain('This document may contain macros')
    expect(click).not.toHaveBeenCalled()

    const continueButton = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Continue',
    )
    await act(async () => {
      continueButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(click).toHaveBeenCalledTimes(1)
    const anchor = click.mock.instances[0] as HTMLAnchorElement
    expect(anchor.download).toBe('macros.pptm')
    expect(anchor.getAttribute('href')).toContain('/file/download?path=slides%2Fmacros.pptm')
    click.mockRestore()
  })

  it('defaults Markdown to preview and exposes an editable source view', async () => {
    await render('README.md')
    await waitFor(() => document.querySelector('h1') !== null)
    expect(document.querySelector('h1')?.textContent).toBe('Demo')
    expect(document.querySelector('textarea')).toBeNull()

    const source = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Source',
    )
    await act(async () => {
      source?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('textarea')?.value === '# Demo\n')
  }, 15000)

  it('defaults CSV to a table preview and saves inline cell edits', async () => {
    fileText = 'name,score\nAda,10\nGrace,20\n'
    await render('data/people.csv')
    expect(document.querySelector('[data-csv-preview]')).not.toBeNull()
    expect(document.body.textContent).toContain('Ada')
    expect(document.body.textContent).toContain('2 rows · 2 columns')
    expect(document.querySelector('textarea')).toBeNull()

    const target = document.querySelector('[data-csv-row="1"][data-csv-column="0"]')
    expect(target).not.toBeNull()
    await act(async () => {
      target?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    const editor = document.querySelector<HTMLTextAreaElement>('.csv-cell-editor')
    expect(editor).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )?.set
      setter?.call(editor, 'Ada L')
      editor?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      editor?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(document.body.textContent).toContain('Ada L')

    const save = document.body.querySelector<HTMLButtonElement>('[aria-label="Save file"]')
    expect(save?.disabled).toBe(false)
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      path: 'data/people.csv',
      data: 'name,score\nAda L,10\nGrace,20\n',
    })

    const source = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Source',
    )
    await act(async () => {
      source?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('textarea')?.value === 'name,score\nAda L,10\nGrace,20\n')
  }, 15000)

  it('starts Markdown in source when opened at a line', async () => {
    await render('README.md', { gotoLine: 1 })
    await waitFor(() => document.querySelector('textarea')?.value === '# Demo\n')
  }, 15000)

  it('defaults SVG to preview and exposes an editable source view', async () => {
    await render('assets/logo.svg')
    const image = document.querySelector('img')
    expect(image?.getAttribute('src')).toContain('data:image/svg+xml')
    expect(document.querySelector('textarea')).toBeNull()
    const source = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Source')
    await act(async () => {
      source?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(document.querySelector('textarea')?.value).toContain('<svg')
    const preview = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Preview')
    await act(async () => preview?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(document.querySelector('img')?.getAttribute('src')).toContain('data:image/svg+xml')
  })

  it('defaults HTML to a sandboxed iframe preview and exposes source', async () => {
    fileText = '<!doctype html><h1>Hello</h1>'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('iframe') !== null)

    const frame = document.querySelector('iframe')
    expect(frame?.getAttribute('src')).toContain('/v1/html-preview/grant-1/docs/index.html')
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-modals')
    expect(frame?.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.textContent).toContain('Loading HTML preview…')

    await act(async () => {
      frame?.dispatchEvent(new Event('load'))
    })
    expect(document.body.textContent).not.toContain('Loading HTML preview…')

    const source = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Source',
    )
    await act(async () => {
      source?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('textarea')?.value === fileText)
    await waitFor(() => htmlPreviewRevoked.includes('grant-1'))

    const preview = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Preview',
    )
    await act(async () => {
      preview?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('iframe') !== null)
    expect(htmlPreviewGrants).toHaveLength(2)
  })

  it('marks an HTML preview stale while editing and reloads after save', async () => {
    fileText = '<h1>One</h1>'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('iframe') !== null)

    const source = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Source',
    )
    await act(async () => {
      source?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('textarea')?.value === fileText)
    edit('<h1>Two</h1>')

    const preview = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Preview',
    )
    await act(async () => {
      preview?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('iframe') !== null)
    const before = document.querySelector('iframe')?.getAttribute('src') ?? ''
    expect(document.body.textContent).toContain('Preview shows the saved file. Save to update.')

    const save = document.body.querySelector<HTMLButtonElement>('[aria-label="Save file"]')
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(writes[0]).toMatchObject({
      path: 'docs/index.html',
      data: '<h1>Two</h1>',
    })
    await waitFor(() => {
      const src = document.querySelector('iframe')?.getAttribute('src') ?? ''
      return src.includes('v=etag-2') && src !== before
    })
    expect(document.body.textContent).not.toContain('Preview shows the saved file. Save to update.')
  })

  it('reloads the HTML frame when the file changes on disk', async () => {
    fileText = '<h1>One</h1>'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('iframe') !== null)
    const before = document.querySelector('iframe')?.getAttribute('src') ?? ''

    fileText = '<h1>Two</h1>'
    fileEtag = 'etag-2'
    statEtag = 'etag-2'
    await act(async () => {
      await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    })
    await waitFor(() => {
      const src = document.querySelector('iframe')?.getAttribute('src') ?? ''
      return src.includes('v=etag-2') && src !== before
    })
  })

  it('shows an HTML preview error with retry and remints the grant', async () => {
    htmlPreviewStatus = 413
    htmlPreviewErrorCode = 'file_too_large'
    fileText = '<h1>Too big</h1>'
    await render('docs/index.html')
    await waitFor(() => document.body.textContent?.includes('HTML preview is unavailable.') === true)

    expect(document.body.textContent).toContain('File is too large to preview')
    expect(document.querySelector('iframe')).toBeNull()
    await waitFor(() => htmlPreviewRevoked.includes('grant-1'))

    htmlPreviewStatus = 200
    const retry = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Retry',
    )
    await act(async () => {
      retry?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('iframe') !== null)
    expect(htmlPreviewGrants).toHaveLength(2)
    expect(document.querySelector('iframe')?.getAttribute('src')).toContain('/v1/html-preview/grant-2/')
  })

  it('asks before reading a folder outside the HTML directory and reloads after allowing it', async () => {
    fileText = '<link rel="stylesheet" href="../shared/app.css">'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('iframe') !== null)
    const before = document.querySelector('iframe')?.getAttribute('src') ?? ''

    htmlPreviewRequestedDirectories = ['shared']
    await act(async () => {
      document.querySelector('iframe')?.dispatchEvent(new Event('load'))
    })
    await waitFor(() =>
      document.body.textContent?.includes('This preview wants to read files in shared.') === true)

    const allow = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Allow folder',
    )
    await act(async () => {
      allow?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(htmlPreviewAuthorizedDirectories).toEqual(['shared'])
    await waitFor(() =>
      document.body.textContent?.includes('This preview wants to read files in shared.') !== true)
    await waitFor(() => {
      const src = document.querySelector('iframe')?.getAttribute('src') ?? ''
      return src !== before && decodeURIComponent(src).endsWith(':0:1')
    })
  })

  it('dismisses a folder request without prompting again in this preview', async () => {
    fileText = '<p>Dismiss</p>'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('iframe') !== null)
    htmlPreviewRequestedDirectories = ['shared']
    await act(async () => {
      document.querySelector('iframe')?.dispatchEvent(new Event('load'))
    })
    await waitFor(() =>
      document.body.textContent?.includes('This preview wants to read files in shared.') === true)

    const dismiss = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Dismiss',
    )
    await act(async () => {
      dismiss?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.body.textContent).not.toContain('This preview wants to read files in shared.')
    expect(htmlPreviewAuthorizedDirectories).toEqual([])
  })

  it('captures a preview element annotation and supports editing and deleting it', async () => {
    fileText = '<button class="primary">Save</button>'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('iframe') !== null)
    const frame = document.querySelector('iframe') as HTMLIFrameElement
    await act(async () => {
      frame.dispatchEvent(new Event('load'))
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          source: 'icode-preview-bridge',
          type: 'ready',
          url: '/v1/html-preview/grant-1/docs/index.html',
          title: 'Demo',
          viewportWidth: 1000,
          viewportHeight: 800,
        },
        source: frame.contentWindow,
      }))
    })
    await waitFor(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (candidate) => candidate.textContent === 'Annotate',
      )
      return button !== undefined && !button.disabled
    })
    const annotate = Array.from(document.querySelectorAll('button')).find(
      (candidate) => candidate.textContent === 'Annotate',
    )
    await act(async () => {
      annotate?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(annotate?.getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          source: 'icode-preview-bridge',
          type: 'picked',
          payload: {
            page: { url: '/v1/html-preview/grant-1/docs/index.html', title: 'Demo', viewportWidth: 1000, viewportHeight: 800, scrollX: 0, scrollY: 0 },
            target: {
              selector: 'button.primary',
              tagName: 'button',
              role: 'button',
              accessibleName: 'Save',
              textSnippet: 'Save',
              htmlSnippet: '<button class="primary">Save</button>',
              cssClasses: 'primary',
              computedStyles: [{ name: 'display', value: 'inline-flex' }],
              rectViewport: { x: 40, y: 50, width: 80, height: 30 },
              rectPage: { x: 40, y: 50, width: 80, height: 30 },
              isFixed: false,
            },
            ancestors: ['main'],
            nearbyText: [],
          },
        },
        source: frame.contentWindow,
      }))
    })
    await waitFor(() => document.querySelector('[data-preview-annotation-card]') !== null)
    const card = document.querySelector('[data-preview-annotation-card]')!
    expect(card.textContent).toContain('button "Save"')
    expect(Array.from(document.querySelectorAll('button')).find(
      (candidate) => candidate.textContent === 'Annotate',
    )?.getAttribute('aria-pressed')).toBe('false')
    const comment = card.querySelector('textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )?.set
      setter?.call(comment, 'Make it smaller')
      comment.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const add = Array.from(card.querySelectorAll('button')).find(
      (button) => button.textContent === 'Add',
    )
    await act(async () => {
      add?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('[data-preview-annotation-tray]') !== null)
    const tray = document.querySelector('[data-preview-annotation-tray]')!
    expect(tray.textContent).toContain('Annotations (1)')
    expect(tray.textContent).toContain('Make it smaller')

    const edit = Array.from(tray.querySelectorAll('button')).find(
      (button) => button.textContent === 'Edit',
    )
    await act(async () => {
      edit?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const editArea = tray.querySelector('textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )?.set
      setter?.call(editArea, 'Make it much smaller')
      editArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = Array.from(tray.querySelectorAll('button')).find(
      (button) => button.textContent === 'Save',
    )
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(tray.textContent).toContain('Make it much smaller')

    const remove = Array.from(tray.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete',
    )
    await act(async () => {
      remove?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => document.querySelector('[data-preview-annotation-tray]') === null)
  })

  it('copies annotation feedback and adds it to a target chat draft', async () => {
    fileText = '<button>Save</button>'
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const activate = vi.fn()
    const injected: string[] = []
    const unsubscribe = subscribeComposerText('hst_1', 'ses_chat', (text) => {
      injected.push(text)
      return true
    })
    try {
      await render('docs/index.html', {
        chatTargets: [{ tabKey: 'chat-tab', sessionId: 'ses_chat', title: 'Chat' }],
        onActivateChatTab: activate,
      })
      await waitFor(() => document.querySelector('iframe') !== null)
      const frame = document.querySelector('iframe') as HTMLIFrameElement
      await act(async () => {
        frame.dispatchEvent(new Event('load'))
      })
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          data: {
            source: 'icode-preview-bridge',
            type: 'picked',
            payload: {
              page: { url: '/v1/html-preview/grant-1/docs/index.html', title: '', viewportWidth: 1000, viewportHeight: 800, scrollX: 0, scrollY: 0 },
              target: {
                selector: 'button',
                tagName: 'button',
                role: 'button',
                accessibleName: 'Save',
                textSnippet: 'Save',
                htmlSnippet: '<button>Save</button>',
                cssClasses: '',
                computedStyles: [],
                rectViewport: { x: 10, y: 10, width: 50, height: 20 },
                rectPage: { x: 10, y: 10, width: 50, height: 20 },
                isFixed: false,
              },
              ancestors: [],
              nearbyText: [],
            },
          },
          source: frame.contentWindow,
        }))
      })
      await waitFor(() => document.querySelector('[data-preview-annotation-card]') !== null)
      const card = document.querySelector('[data-preview-annotation-card]')!
      const textarea = card.querySelector('textarea')!
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value',
        )?.set
        setter?.call(textarea, 'Too tall')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const add = Array.from(card.querySelectorAll('button')).find(
        (button) => button.textContent === 'Add',
      )
      await act(async () => {
        add?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await waitFor(() => document.querySelector('[data-preview-annotation-tray]') !== null)
      const tray = document.querySelector('[data-preview-annotation-tray]')!
      const copy = Array.from(tray.querySelectorAll('button')).find(
        (button) => button.textContent === 'Copy feedback',
      )
      await act(async () => {
        copy?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        await new Promise((resolve) => window.setTimeout(resolve, 0))
      })
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('## Design Feedback: docs/index.html'))
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Too tall'))

      const addToChat = Array.from(tray.querySelectorAll('button')).find(
        (button) => button.textContent === 'Add to chat',
      )
      await act(async () => {
        addToChat?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(injected).toHaveLength(1)
      expect(injected[0]).toContain('**Feedback:** Too tall')
      expect(activate).toHaveBeenCalledWith('chat-tab')
    } finally {
      unsubscribe()
    }
  })

  it('uses a bound desktop preview webview and sends bridge commands over its IPC channel', async () => {
    const bind = vi.fn(async (originKey: string) => ({
      url: `icode-preview://${originKey}/docs/index.html`,
      bindingId: 'binding-1',
    }))
    const unbind = vi.fn()
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: {
        preview: {
          enabled: true,
          partition: 'persist:icode-html-preview',
          bind,
          unbind,
        },
      },
    })
    fileText = '<p>Desktop preview</p>'
    await render('docs/index.html')
    await waitFor(() => document.querySelector('webview') !== null)

    expect(document.querySelector('iframe')).toBeNull()
    const webview = document.querySelector('webview') as HTMLElement
    expect(webview.getAttribute('partition')).toBe('persist:icode-html-preview')
    expect(webview.getAttribute('src')).toMatch(/^icode-preview:\/\/p[0-9a-f]{16}\/docs\/index\.html\?v=/)
    expect(bind).toHaveBeenCalledWith(
      expect.stringMatching(/^p[0-9a-f]{16}$/),
      '/v1/html-preview/grant-1/docs/index.html',
    )
    const originKey = bind.mock.calls[0]?.[0] as string

    const send = vi.fn()
    Object.defineProperty(webview, 'send', { configurable: true, value: send })
    const ready = new Event('ipc-message')
    Object.defineProperties(ready, {
      channel: { value: 'icode-preview-guest-message' },
      args: {
        value: [{
          source: 'icode-preview-bridge',
          type: 'ready',
          url: '/docs/index.html',
          title: 'Demo',
          viewportWidth: 1000,
          viewportHeight: 800,
        }],
      },
    })
    await act(async () => {
      webview.dispatchEvent(ready)
    })
    await waitFor(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (candidate) => candidate.textContent === 'Annotate',
      )
      return button !== undefined && !button.disabled
    })
    const annotate = Array.from(document.querySelectorAll('button')).find(
      (candidate) => candidate.textContent === 'Annotate',
    )
    await act(async () => {
      annotate?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(send).toHaveBeenCalledWith('icode-preview-host-message', expect.objectContaining({
      source: 'icode-preview-host',
      type: 'pick',
      active: true,
    }))

    const source = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Source',
    )
    await act(async () => {
      source?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() =>
      unbind.mock.calls.some(([key, bindingId]) => key === originKey && bindingId === 'binding-1'))
  })

  it('starts HTML in source when opened at a line', async () => {
    fileText = '<h1>Line</h1>'
    await render('docs/index.html', { gotoLine: 1 })
    await waitFor(() => document.querySelector('textarea')?.value === fileText)
    expect(htmlPreviewGrants).toHaveLength(0)
  })

})
