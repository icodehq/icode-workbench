import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Badge } from './Badge'

describe('Badge', () => {
  it('renders status text and pulse', () => {
    const html = renderToStaticMarkup(createElement(Badge, { status: 'processing', text: 'Running' }))
    expect(html).toContain('Running')
    expect(html).toContain('animate-pulse')
    expect(html).toContain('text-[10px]')
  })

  it('exposes a title when there is no text', () => {
    const html = renderToStaticMarkup(createElement(Badge, { status: 'error', title: 'Failed' }))
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="Failed"')
  })
})
