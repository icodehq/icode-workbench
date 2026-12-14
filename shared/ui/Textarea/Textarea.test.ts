import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Textarea } from './Textarea'

describe('Textarea', () => {
  it('renders the standalone field chrome by default', () => {
    const html = renderToStaticMarkup(
      createElement(Textarea, { placeholder: 'Message', size: 'sm' }),
    )
    expect(html).toContain('<textarea')
    expect(html).toContain('border-line')
    expect(html).toContain('text-label')
    expect(html).toContain('placeholder="Message"')
  })

  it('drops its own border when a composer card owns it', () => {
    const html = renderToStaticMarkup(createElement(Textarea, { bordered: false }))
    expect(html).not.toContain('border-line')
    expect(html).toContain('border-0')
    expect(html).toContain('text-body')
  })
})
