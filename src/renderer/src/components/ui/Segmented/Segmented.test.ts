import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Segmented } from './index'

describe('Segmented', () => {
  it('renders a radiogroup with the first option selected by default', () => {
    const html = renderToStaticMarkup(
      createElement(Segmented, { options: ['Open', 'Clone'], 'aria-label': 'Mode' })
    )
    expect(html).toContain('role="radiogroup"')
    expect(html).toContain('aria-label="Mode"')
    expect(html.match(/type="radio"/g)).toHaveLength(2)
    expect(html.match(/checked=""/g)).toHaveLength(1)
    expect(html).toContain('Open')
    expect(html).toContain('Clone')
  })

  it('honours defaultValue', () => {
    const html = renderToStaticMarkup(
      createElement(Segmented, {
        options: [
          { value: 'open', label: 'Open' },
          { value: 'clone', label: 'Clone' }
        ],
        defaultValue: 'clone'
      })
    )
    const cloneIndex = html.indexOf('Clone')
    const checkedBefore = html.lastIndexOf('checked=""', cloneIndex)
    expect(checkedBefore).toBeGreaterThan(-1)
  })

  it('disables every radio with the group', () => {
    const html = renderToStaticMarkup(
      createElement(Segmented, { options: ['One', 'Two'], disabled: true })
    )
    expect(html.match(/disabled=""/g)).toHaveLength(2)
  })

  it('passes option metadata through', () => {
    const html = renderToStaticMarkup(
      createElement(Segmented, {
        options: [
          { value: 1, label: 'One', title: 'First', testId: 'segment-one' },
          { value: 2, label: 'Two', disabled: true }
        ]
      })
    )
    expect(html).toContain('data-testid="segment-one"')
    expect(html).toContain('title="First"')
    expect(html.match(/disabled=""/g)).toHaveLength(1)
  })
})
