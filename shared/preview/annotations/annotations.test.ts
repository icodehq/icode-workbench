import { describe, expect, it } from 'vitest'
import { formatPreviewAnnotationsAsMarkdown } from './format'
import type { PreviewAnnotation, PreviewGrabPayload } from './types'
import {
  normalizeAnnotationComment,
  normalizeAnnotationIntent,
  normalizePreviewGrabPayload,
  previewElementLabel,
} from './validate'

function payload(): PreviewGrabPayload {
  return {
    page: {
      url: '/v1/html-preview/grant/docs/index.html',
      title: 'Demo',
      viewportWidth: 1000,
      viewportHeight: 800,
      scrollX: 0,
      scrollY: 0,
    },
    target: {
      selector: 'main > button.primary',
      tagName: 'button',
      role: 'button',
      accessibleName: 'Save',
      textSnippet: 'Save changes',
      htmlSnippet: '<button class="primary">Save</button>',
      cssClasses: 'primary',
      computedStyles: [
        { name: 'display', value: 'inline-flex' },
        { name: 'height', value: '40px' },
      ],
      rectViewport: { x: 20, y: 30, width: 100, height: 40 },
      rectPage: { x: 20, y: 30, width: 100, height: 40 },
      isFixed: false,
    },
    ancestors: ['main', 'body'],
    nearbyText: ['Cancel', 'Delete'],
  }
}

function annotation(): PreviewAnnotation {
  return {
    id: 'a1',
    intent: 'change',
    comment: 'Make the button shorter',
    createdAt: '2026-12-16T00:00:00.000Z',
    payload: payload(),
  }
}

describe('preview annotation validation', () => {
  it('validates untrusted bridge payloads and clamps budgets', () => {
    const normalized = normalizePreviewGrabPayload({
      page: { url: 'x'.repeat(5000), viewportWidth: 'bad', viewportHeight: 800 },
      target: {
        selector: 'button.primary',
        tagName: 'BUTTON',
        accessibleName: 'Save',
        textSnippet: 'Save changes',
        htmlSnippet: 'h'.repeat(6000),
        computedStyles: Array.from({ length: 30 }, (_, index) => ({
          name: `p${index}`,
          value: 'v'.repeat(300),
        })),
        rectViewport: { x: 1, y: 2, width: -5, height: 4 },
      },
      ancestors: Array.from({ length: 20 }, () => 'a'.repeat(300)),
      nearbyText: Array.from({ length: 20 }, () => 'b'.repeat(300)),
    })
    expect(normalized).not.toBeNull()
    expect(normalized?.page.url.length).toBe(1000)
    expect(normalized?.page.viewportWidth).toBe(0)
    expect(normalized?.target.tagName).toBe('button')
    expect(normalized?.target.htmlSnippet.length).toBe(4096)
    expect(normalized?.target.computedStyles).toHaveLength(20)
    expect(normalized?.target.computedStyles[0]?.value.length).toBe(160)
    expect(normalized?.target.rectViewport.width).toBe(0)
    expect(normalized?.ancestors).toHaveLength(10)
    expect(normalized?.nearbyText).toHaveLength(10)
    expect(normalizePreviewGrabPayload({ target: { selector: '', tagName: 'div' } })).toBeNull()
    expect(normalizePreviewGrabPayload('nope')).toBeNull()
  })

  it('normalizes comment, intent, and element labels', () => {
    expect(normalizeAnnotationComment(`  ${'x'.repeat(3000)}  `)).toHaveLength(2000)
    expect(normalizeAnnotationIntent('question')).toBe('question')
    expect(normalizeAnnotationIntent('other')).toBe('change')
    expect(previewElementLabel(payload())).toBe('button "Save"')
    const unnamed = payload()
    unnamed.target.accessibleName = ''
    unnamed.target.textSnippet = 'Save changes'
    expect(previewElementLabel(unnamed)).toBe('button "Save changes"')
  })
})

describe('formatPreviewAnnotationsAsMarkdown', () => {
  it('formats compact feedback by default', () => {
    const markdown = formatPreviewAnnotationsAsMarkdown('docs/index.html', [annotation()])
    expect(markdown).toContain('## Design Feedback: docs/index.html')
    expect(markdown).toContain('### 1. button "Save"')
    expect(markdown).toContain('**Intent:** change')
    expect(markdown).toContain('**Selector:** `main > button.primary`')
    expect(markdown).toContain('**Text:** "Save changes"')
    expect(markdown).toContain('**Feedback:** Make the button shorter')
    expect(markdown).not.toContain('**Styles:**')
    expect(markdown).not.toContain('**HTML:**')
  })

  it('adds diagnostics when requested and handles fences', () => {
    const item = annotation()
    item.payload.target.htmlSnippet = '```html\n<button>`x`</button>\n```'
    const markdown = formatPreviewAnnotationsAsMarkdown('docs/index.html', [item], {
      includeDiagnostics: true,
    })
    expect(markdown).toContain('**Bounds:** x=20, y=30, 100x40')
    expect(markdown).toContain('**Classes:** `primary`')
    expect(markdown).toContain('- display: inline-flex')
    expect(markdown).toContain('**Ancestors:** main < body')
    expect(markdown).toContain('````html')
    expect(markdown).toContain('**Nearby text:**')
    expect(formatPreviewAnnotationsAsMarkdown('a.html', [])).toBe('')
  })

  it('escapes inline code and keeps comments bounded', () => {
    const item = annotation()
    item.payload.target.selector = 'a`b`c'
    item.comment = 'Use a `code` sample'
    const markdown = formatPreviewAnnotationsAsMarkdown('a`b.html', [item])
    expect(markdown).toContain('``a`b`c``')
    expect(markdown).toContain('`a`b.html`')
    expect(markdown).toContain('Use a `code` sample')
  })
})
