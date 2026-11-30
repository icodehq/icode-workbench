import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Checkbox } from './index'

const noop = (): void => {}

describe('Checkbox', () => {
  it('renders a labelled checkbox with its text', () => {
    const html = renderToStaticMarkup(
      createElement(Checkbox, { checked: false, onChange: noop }, 'Accept the terms')
    )
    expect(html).toContain('<label')
    expect(html).toContain('Accept the terms')
    expect(html).toContain('type="checkbox"')
  })

  it('renders a bare box without a label when there are no children', () => {
    const html = renderToStaticMarkup(createElement(Checkbox, { checked: false, onChange: noop }))
    expect(html).not.toContain('<label')
    expect(html).toContain('type="checkbox"')
  })

  it('paints the checked box and the tick', () => {
    const html = renderToStaticMarkup(createElement(Checkbox, { checked: true, onChange: noop }))
    expect(html).toContain('bg-accent')
    expect(html).toContain('data-checkbox-icon="check"')
  })

  it('paints the mixed state as a dash', () => {
    const html = renderToStaticMarkup(
      createElement(Checkbox, { checked: false, indeterminate: true, onChange: noop })
    )
    expect(html).toContain('data-checkbox-icon="indeterminate"')
  })

  it('dims a disabled checkbox', () => {
    const html = renderToStaticMarkup(
      createElement(Checkbox, { checked: false, disabled: true, onChange: noop })
    )
    expect(html).toContain('opacity-50')
    expect(html).toContain('disabled')
  })
})
