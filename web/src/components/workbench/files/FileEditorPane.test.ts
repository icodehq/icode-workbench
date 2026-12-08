import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fileBuffers.resetForTests()
    conflict = false
    writes = []
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/file')) {
        return jsonResponse(200, {
          path: 'README.md',
          data: '# Demo\n',
          size: 7,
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

  async function render() {
    await act(async () => {
      root.render(createElement(FileEditorPane, {
        hostId: 'hst_1',
        repoId: 'repo_1',
        worktreeId: 'wt_1',
        path: 'README.md',
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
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
      path: 'README.md',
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
})
