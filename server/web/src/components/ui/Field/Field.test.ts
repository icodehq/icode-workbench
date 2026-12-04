import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Field } from './Field'

describe('Field', () => {
  it('renders a label, required marker, and child control', () => {
    const html = renderToStaticMarkup(createElement(Field, {
      label: 'Agent',
      required: true,
      children: createElement('input', { 'aria-label': 'Agent' }),
    }))

    expect(html).toContain('Agent')
    expect(html).toContain('*')
    expect(html).toContain('<input')
  })

  it('shows a hint when there is no error', () => {
    const html = renderToStaticMarkup(createElement(Field, {
      label: 'Title',
      hint: 'Optional.',
      children: createElement('input'),
    }))

    expect(html).toContain('Optional.')
  })

  it('prefers the error over the hint', () => {
    const html = renderToStaticMarkup(createElement(Field, {
      label: 'Title',
      hint: 'Optional.',
      error: 'Title is required.',
      children: createElement('input'),
    }))

    expect(html).toContain('Title is required.')
    expect(html).not.toContain('Optional.')
    expect(html).toContain('text-danger')
  })
})
