import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button } from './Button'

describe('Button', () => {
  it('renders type, size and block classes', () => {
    const html = renderToStaticMarkup(
      createElement(Button, { type: 'default', size: 'small', block: true }, 'Cancel'),
    )
    expect(html).toContain('Cancel')
    expect(html).toContain('h-8')
    expect(html).toContain('border-line')
    expect(html).toContain('w-full')
    expect(html).toContain('type="button"')
  })

  it('disables and marks a loading button', () => {
    const html = renderToStaticMarkup(createElement(Button, { loading: true }, 'Saving'))
    expect(html).toContain('disabled=""')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('animate-spin')
  })
})
