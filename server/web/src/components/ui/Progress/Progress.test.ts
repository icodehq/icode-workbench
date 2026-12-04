import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Progress } from './Progress'

describe('Progress', () => {
  it('renders a determinate bar with an accessible value', () => {
    const html = renderToStaticMarkup(createElement(Progress, { value: 42, label: 'Clone' }))
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-label="Clone"')
    expect(html).toContain('aria-valuenow="42"')
    expect(html).toContain('width:42%')
  })

  it('clamps out-of-range values', () => {
    expect(renderToStaticMarkup(createElement(Progress, { value: -5 }))).toContain('aria-valuenow="0"')
    expect(renderToStaticMarkup(createElement(Progress, { value: 150 }))).toContain('aria-valuenow="100"')
  })

  it('renders an indeterminate bar without a value', () => {
    const html = renderToStaticMarkup(createElement(Progress, { label: 'Preparing' }))
    expect(html).toContain('role="progressbar"')
    expect(html).not.toContain('aria-valuenow')
    expect(html).toContain('progress-indeterminate')
  })
})
