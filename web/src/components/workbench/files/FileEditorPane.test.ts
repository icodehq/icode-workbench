import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMarkdownPreview } from '@shared/markdown/lazy'
import { FileEditorPane } from './FileEditorPane'
import { fileBuffers } from './file-buffers'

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
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/files/stat')) {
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
          : '# Demo\n'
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
