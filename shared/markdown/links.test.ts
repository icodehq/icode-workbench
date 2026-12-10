import { describe, expect, it } from 'vitest'
import { isMarkdownPath } from './markdown-kinds'
import { resolveMarkdownHref, resolveMarkdownImage } from './links'

describe('isMarkdownPath', () => {
  it('accepts the GitHub markdown extensions case-insensitively', () => {
    expect(isMarkdownPath('README.md')).toBe(true)
    expect(isMarkdownPath('docs/Guide.MARKDOWN')).toBe(true)
    expect(isMarkdownPath('notes.mkdn')).toBe(true)
    expect(isMarkdownPath('.md')).toBe(false)
    expect(isMarkdownPath('README.mdx')).toBe(false)
    expect(isMarkdownPath('README')).toBe(false)
    expect(isMarkdownPath('docs.md/README')).toBe(false)
  })
})

describe('resolveMarkdownHref', () => {
  const current = 'docs/guide/intro.md'

  it('resolves relative links against the document directory', () => {
    expect(resolveMarkdownHref('./setup.md', current)).toEqual({
      kind: 'file',
      path: 'docs/guide/setup.md',
      anchor: null,
    })
    expect(resolveMarkdownHref('../index.md', current)).toEqual({
      kind: 'file',
      path: 'docs/index.md',
      anchor: null,
    })
    expect(resolveMarkdownHref('img/logo.png', current)).toEqual({
      kind: 'file',
      path: 'docs/guide/img/logo.png',
      anchor: null,
    })
  })

  it('resolves root-relative links from the worktree root', () => {
    expect(resolveMarkdownHref('/README.md', current)).toEqual({
      kind: 'file',
      path: 'README.md',
      anchor: null,
    })
  })

  it('rejects escapes above the worktree root, including encoded dots', () => {
    expect(resolveMarkdownHref('../../../../etc/passwd', current)).toEqual({
      kind: 'blocked',
      reason: 'outside-worktree',
    })
    expect(resolveMarkdownHref('..%2F..%2F..%2Fsecret.md', 'README.md')).toEqual({
      kind: 'blocked',
      reason: 'outside-worktree',
    })
  })

  it('keeps query strings out of the path and decodes them', () => {
    expect(resolveMarkdownHref('my%20doc.md?plain=1', current)).toEqual({
      kind: 'file',
      path: 'docs/guide/my doc.md',
      anchor: null,
    })
  })

  it('classifies anchors and external links', () => {
    expect(resolveMarkdownHref('#install', current)).toEqual({
      kind: 'anchor',
      anchor: 'install',
    })
    expect(resolveMarkdownHref('https://example.com/a?b=1', current)).toEqual({
      kind: 'external',
      href: 'https://example.com/a?b=1',
    })
    expect(resolveMarkdownHref('//example.com/a', current)).toEqual({
      kind: 'external',
      href: 'https://example.com/a',
    })
  })

  it('blocks insecure and unsupported schemes', () => {
    expect(resolveMarkdownHref('http://example.com', current)).toEqual({
      kind: 'blocked',
      reason: 'insecure',
    })
    expect(resolveMarkdownHref('javascript:alert(1)', current)).toEqual({
      kind: 'blocked',
      reason: 'unsupported',
    })
    expect(resolveMarkdownHref('file:///etc/passwd', current)).toEqual({
      kind: 'blocked',
      reason: 'unsupported',
    })
  })

  it('rejects directories and malformed escapes', () => {
    expect(resolveMarkdownHref('docs/', current)).toEqual({
      kind: 'blocked',
      reason: 'unsupported',
    })
    expect(resolveMarkdownHref('%E0%A4%A', current)).toEqual({
      kind: 'blocked',
      reason: 'invalid',
    })
  })

  it('treats a same-file anchor as a file target', () => {
    expect(resolveMarkdownHref('intro.md#setup', current)).toEqual({
      kind: 'file',
      path: 'docs/guide/intro.md',
      anchor: 'setup',
    })
  })
})

describe('resolveMarkdownImage', () => {
  const current = 'docs/intro.md'

  it('classifies remote HTTPS and protocol-relative images', () => {
    expect(resolveMarkdownImage('https://img.example/x.png', current)).toEqual({
      kind: 'remote',
      url: 'https://img.example/x.png',
    })
    expect(resolveMarkdownImage('//img.example/x.png', current)).toEqual({
      kind: 'remote',
      url: 'https://img.example/x.png',
    })
  })

  it('resolves local images and strips query/fragment', () => {
    expect(resolveMarkdownImage('./img/logo.svg?v=2#x', current)).toEqual({
      kind: 'local',
      path: 'docs/img/logo.svg',
    })
  })

  it('blocks HTTP and non-image URLs', () => {
    expect(resolveMarkdownImage('http://img.example/x.png', current)).toEqual({
      kind: 'blocked',
      reason: 'insecure',
    })
    expect(resolveMarkdownImage('data:image/png;base64,AAAA', current)).toEqual({
      kind: 'blocked',
      reason: 'unsupported',
    })
  })

  it('rejects escapes above the worktree root', () => {
    expect(resolveMarkdownImage('../../x.png', current)).toEqual({
      kind: 'blocked',
      reason: 'outside-worktree',
    })
  })
})
