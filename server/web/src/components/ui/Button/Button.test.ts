import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button } from './Button'

describe('Button', () => {
  it('renders variant, size and block classes', () => {
    const html = renderToStaticMarkup(
      createElement(Button, { variant: 'secondary', size: 'sm', block: true }, 'Cancel'),
    )
    expect(html).toContain('Cancel')
    expect(html).toContain('h-9')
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
