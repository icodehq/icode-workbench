import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Alert } from './Alert'

describe('Alert', () => {
  it('uses alert semantics for errors and status for success', () => {
    expect(renderToStaticMarkup(createElement(Alert, { type: 'error', message: 'Failure' }))).toContain('role="alert"')
    expect(renderToStaticMarkup(createElement(Alert, { type: 'success', message: 'Saved' }))).toContain('role="status"')
  })

  it('renders message, description and a close button', () => {
    const html = renderToStaticMarkup(
      createElement(Alert, { type: 'warning', message: 'Careful', description: 'Check the branch', closable: true }),
    )
    expect(html).toContain('Careful')
    expect(html).toContain('Check the branch')
    expect(html).toContain('aria-label="Dismiss"')
  })
})
