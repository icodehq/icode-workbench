import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OFFICE_PREVIEW_MAX_BYTES } from '@shared/client/office-kinds'
import { loadMarkdownPreview } from '@shared/markdown/lazy'
import { FileEditorPane } from '@shared/workbench/files/FileEditorPane'
import { fileBuffers } from '@shared/workbench/files/file-buffers'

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
          etag: 'image-etag-1',
        })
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
          etag: 'etag-1',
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

})
