import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownPreview } from './MarkdownPreview'
import type { MarkdownLabels, MarkdownPreviewProps } from './types'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>' })),
  },
}))

// happy-dom's SVG parsing makes DOMPurify drop the <svg> wrapper; the real
// sanitizer config is exercised in the browser, not in this DOM shim.
vi.mock('dompurify', () => ({
  default: { sanitize: (svg: string) => svg },
}))

const labels: MarkdownLabels = {
  copyCode: 'Copy code',
  copied: 'Copied',
  contents: 'Contents',
  imageUnavailable: 'Image unavailable',
  httpsRequired: 'Images must use HTTPS',
  diagramError: 'Diagram error',
  footnotes: 'Footnotes',
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

describe('MarkdownPreview', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  async function render(
    source: string,
    props: Partial<MarkdownPreviewProps> = {},
  ): Promise<void> {
    await act(async () => {
      root.render(createElement(MarkdownPreview, {
        source,
        path: 'docs/README.md',
        labels,
        ...props,
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  it('renders GFM tables, task lists and strikethrough', async () => {
    await render([
      '| a | b |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '- [x] done',
      '- [ ] todo',
      '',
      '~~gone~~',
    ].join('\n'))
    expect(container.querySelector('table')).not.toBeNull()
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
    expect(container.querySelector('del')?.textContent).toBe('gone')
  })

  it('sanitizes raw HTML and keeps safe details', async () => {
    await render([
      '<script>alert(1)</script>',
      '<img src="x" onerror="alert(1)">',
      '<a href="javascript:alert(1)">bad</a>',
      '<details open><summary>More</summary>Body</details>',
    ].join('\n\n'))
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('[onerror]')).toBeNull()
    expect(container.querySelector('a[href^="javascript"]')).toBeNull()
    expect(container.querySelector('details')?.hasAttribute('open')).toBe(true)
  })

  it('renders GitHub callouts with a localized title', async () => {
    await render('> [!WARNING]\n> Careful')
    const callout = container.querySelector('[data-callout="warning"]')
    expect(callout).not.toBeNull()
    expect(callout?.textContent).toContain('Warning')
    expect(callout?.textContent).toContain('Careful')
  })

  it('renders footnotes with matching ids and links', async () => {
    await render('Text[^1]\n\n[^1]: note')
    expect(container.querySelector('li#user-content-fn-1')).not.toBeNull()
    expect(container.querySelector('a[href="#user-content-fn-1"]')).not.toBeNull()
    expect(container.querySelector('a#user-content-fnref-1')).not.toBeNull()
    expect(container.querySelector('#footnote-label')?.textContent).toBe('Footnotes')
  })

  it('adds heading ids and reports the outline', async () => {
    const onOutlineChange = vi.fn()
    await render('# Title\n\n## Install\n\n### Details', { onOutlineChange })
    expect(container.querySelector('h1')?.id).toBe('title')
    expect(container.querySelector('h2')?.id).toBe('install')
    expect(onOutlineChange).toHaveBeenCalledWith([
      { id: 'title', level: 1, text: 'Title' },
      { id: 'install', level: 2, text: 'Install' },
      { id: 'details', level: 3, text: 'Details' },
    ])
  })

  it('opens external links safely and tags them for the shell', async () => {
    await render('[site](https://example.com/a)')
    const anchor = container.querySelector('a')
    expect(anchor?.getAttribute('href')).toBe('https://example.com/a')
    expect(anchor?.getAttribute('target')).toBe('_blank')
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('opens relative links through the callback', async () => {
    const onOpenFile = vi.fn()
    await render('[setup](./setup.md)', { onOpenFile })
    const anchor = container.querySelector('a')
    await act(async () => {
      anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onOpenFile).toHaveBeenCalledWith('docs/setup.md', undefined)
  })

  it('scrolls same-document anchors locally', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    await render('# Install\n\n[go](#install)')
    const anchor = container.querySelector('a')
    await act(async () => {
      anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(scrollIntoView).toHaveBeenCalled()
  })

  it('renders HTTPS images with no-referrer and blocks HTTP images', async () => {
    await render([
      '![remote](https://img.example/logo.png)',
      '',
      '![insecure](http://img.example/logo.png)',
    ].join('\n'))
    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toBe('https://img.example/logo.png')
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(container.textContent).toContain('insecure')
  })

  it('resolves local images through the callback and falls back to alt text', async () => {
    const resolveImage = vi.fn(async (path: string) =>
      path.endsWith('.svg') ? 'data:image/svg+xml,<svg/>' : null)
    await render('![logo](./logo.svg)\n\n![missing](./missing.png)', { resolveImage })
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toContain('data:image/svg+xml')
    expect(container.textContent).toContain('missing')
  })

  it('copies code fence text', async () => {
    await render('```js\nconst answer = 42\n```')
    const copy = container.querySelector('.markdown-code-copy')
    expect(copy?.textContent).toBe('Copy code')
    await act(async () => {
      copy?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('const answer = 42\n')
    expect(copy?.textContent).toBe('Copied')
  })

  it('highlights fenced code and renders math', async () => {
    await render('```js\nconst answer = 42\n```\n\n$e^{i\\pi}+1=0$')
    expect(container.querySelector('.hljs-keyword')).not.toBeNull()
    expect(container.querySelector('.katex')).not.toBeNull()
  })

  it('hides YAML frontmatter', async () => {
    await render('---\ntitle: Demo\n---\n\n# Body')
    expect(container.textContent).not.toContain('title: Demo')
    expect(container.querySelector('h1')?.textContent).toBe('Body')
  })

  it('renders mermaid fences as diagrams', async () => {
    await render('```mermaid\ngraph TD; A-->B;\n```')
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20))
    })
    expect(container.querySelector('.markdown-mermaid svg')).not.toBeNull()
  })
})
