import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Select } from './Select'

function render(props: Parameters<typeof Select>[0]): string {
  return renderToStaticMarkup(createElement(Select, props,
    createElement('option', { value: 'claude' }, 'Claude Code'),
    createElement('option', { value: 'codex' }, 'Codex'),
  ))
}

describe('Select', () => {
  it('renders a native select with its options', () => {
    const html = render({ value: 'claude', 'aria-label': 'Agent', disabled: true })
    expect(html).toContain('<select')
    expect(html).toContain('Claude Code')
    expect(html).toContain('Codex')
    expect(html).toContain('disabled')
    expect(html).toContain('appearance-none')
  })

  it('applies size and status styles', () => {
    expect(render({ size: 'small' })).toContain('h-9')
    expect(render({})).toContain('h-11')
    expect(render({ status: 'error' })).toContain('border-danger')
    expect(render({ status: 'warning' })).toContain('border-warning')
  })
})
