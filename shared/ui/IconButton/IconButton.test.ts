import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IconButton } from './IconButton'

describe('IconButton', () => {
  it('requires a label and renders it as the accessible name', () => {
    const html = renderToStaticMarkup(
      createElement(IconButton, {
        label: 'Attach a file',
        icon: createElement('svg', { 'data-test': 'icon' }),
      }),
    )
    expect(html).toContain('aria-label="Attach a file"')
    expect(html).toContain('data-test="icon"')
    expect(html).toContain('size-7')
  })
})
