import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Input } from './Input'

describe('Input', () => {
  it('renders status and addon affordances', () => {
    const html = renderToStaticMarkup(
      createElement(Input, { status: 'error', prefix: 'P', allowClear: true, value: 'x' }),
    )
    expect(html).toContain('border-danger')
    expect(html).toContain('aria-label="Clear"')
  })

  it('supports the compact size', () => {
    const html = renderToStaticMarkup(createElement(Input, { size: 'compact', prefix: 'P' }))
    expect(html).toContain('h-7')
  })

  it('renders the password variant with a visibility control', () => {
    const html = renderToStaticMarkup(createElement(Input.Password, { name: 'password' }))
    expect(html).toContain('type="password"')
    expect(html).toContain('aria-label="Show password"')
  })
})
