import { describe, expect, it, vi } from 'vitest'

import { installOfficeLinkHandler, sanitizeOfficeCss, sanitizeOfficeTree } from './sanitize'

function tree(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('sanitizeOfficeCss', () => {
  it('removes imports, expression, behavior, and fixed positioning', () => {
    const css = [
      '@import url("https://evil.test/a.css");',
      '.x { width: expression(alert(1)); behavior: url(#default#time2); position: fixed; }',
    ].join('\n')

    const sanitized = sanitizeOfficeCss(css)

    expect(sanitized).not.toContain('@import')
    expect(sanitized).not.toContain('expression')
    expect(sanitized).not.toContain('behavior')
    expect(sanitized).toContain('position: static')
  })

  it('keeps data and fragment URLs but drops external fetches', () => {
    const css = [
      '.a { background: url(https://evil.test/a.png); }',
      '.b { background: url("data:image/png;base64,AAAA"); }',
      '.c { background: url(#pattern); }',
      '.d { src: url(font.woff2); }',
    ].join('\n')

    const sanitized = sanitizeOfficeCss(css)

    expect(sanitized).not.toContain('evil.test')
    expect(sanitized).not.toContain('font.woff2')
    expect(sanitized).toContain('data:image/png;base64,AAAA')
    expect(sanitized).toContain('url(#pattern)')
  })

  it('drops oversized stylesheets', () => {
    expect(sanitizeOfficeCss('a'.repeat(2 * 1024 * 1024 + 1))).toBe('')
  })
})

describe('sanitizeOfficeTree', () => {
  it('removes active elements and event-handler attributes', () => {
    const root = tree([
      '<script>window.pwned = true</script>',
      '<iframe srcdoc="<script>1</script>"></iframe>',
      '<object data="x"></object>',
      '<form action="/x"><input autofocus></form>',
      '<button onclick="alert(1)">Go</button>',
      '<div onclick="alert(1)" onmouseover="alert(2)">text</div>',
      '<svg><foreignObject><div>html</div></foreignObject></svg>',
      '<p>kept</p>',
    ].join(''))

    sanitizeOfficeTree(root)

    expect(root.querySelector('script')).toBeNull()
    expect(root.querySelector('iframe')).toBeNull()
    expect(root.querySelector('object')).toBeNull()
    expect(root.querySelector('form')).toBeNull()
    expect(root.querySelector('button')).toBeNull()
    expect(root.querySelector('foreignobject')).toBeNull()
    expect(root.querySelector('[onclick]')).toBeNull()
    expect(root.querySelector('[onmouseover]')).toBeNull()
    expect(root.querySelector('p')?.textContent).toBe('kept')
  })

  it('neutralizes navigation and dangerous URLs', () => {
    const root = tree([
      '<a href="https://example.test/doc" target="_blank">https</a>',
      '<a href="javascript:alert(1)">js</a>',
      '<a href="file:///etc/passwd">file</a>',
      '<img src="https://evil.test/pixel.png" srcset="https://evil.test/2x.png 2x">',
      '<img src="data:image/png;base64,AAAA">',
    ].join(''))

    sanitizeOfficeTree(root)

    const links = Array.from(root.querySelectorAll('a'))
    expect(links[0]?.getAttribute('href')).toBeNull()
    expect(links[0]?.getAttribute('data-office-href')).toBe('https://example.test/doc')
    expect(links[0]?.getAttribute('target')).toBeNull()
    expect(links[1]?.getAttribute('data-office-href')).toBeNull()
    expect(links[2]?.getAttribute('data-office-href')).toBeNull()

    const images = Array.from(root.querySelectorAll('img'))
    expect(images[0]?.getAttribute('src')).toBeNull()
    expect(images[0]?.getAttribute('srcset')).toBeNull()
    expect(images[1]?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
  })

  it('scrubs style text and style attributes', () => {
    const root = tree([
      '<style>@import url("https://evil.test/a.css"); .p { position: fixed; }</style>',
      '<p style="position: fixed; background: url(https://evil.test/a.png)">text</p>',
    ].join(''))

    sanitizeOfficeTree(root)

    const style = root.querySelector('style')?.textContent ?? ''
    expect(style).not.toContain('@import')
    expect(style).not.toContain('fixed')
    const inline = root.querySelector('p')?.getAttribute('style') ?? ''
    expect(inline).not.toContain('fixed')
    expect(inline).not.toContain('evil.test')
  })
})

describe('installOfficeLinkHandler', () => {
  it('routes delegated link clicks through the host opener', () => {
    const root = tree('<a data-office-href="https://example.test/doc">doc</a>')
    const opened: string[] = []
    const cleanup = installOfficeLinkHandler(root, (url) => opened.push(url))

    root.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(opened).toEqual(['https://example.test/doc'])
    cleanup()
  })

  it('ignores fragments and unmarked elements', () => {
    const root = tree([
      '<a data-office-href="#section">section</a>',
      '<span>plain</span>',
    ].join(''))
    const opened: string[] = []
    const cleanup = installOfficeLinkHandler(root, (url) => opened.push(url))

    root.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    root.querySelector('span')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(opened).toEqual([])
    cleanup()
  })
})
