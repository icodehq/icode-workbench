import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Alert } from './Alert'

describe('Alert', () => {
  it('uses alert semantics for errors and status for success', () => {
    expect(renderToStaticMarkup(createElement(Alert, { tone: 'error', title: 'Failure' }))).toContain('role="alert"')
    expect(renderToStaticMarkup(createElement(Alert, { tone: 'success', title: 'Saved' }))).toContain('role="status"')
  })

  it('renders title, description and a close button', () => {
    const html = renderToStaticMarkup(
      createElement(Alert, { tone: 'warning', title: 'Careful', description: 'Check the branch', closable: true }),
    )
    expect(html).toContain('Careful')
    expect(html).toContain('Check the branch')
    expect(html).toContain('aria-label="Dismiss"')
  })
})
