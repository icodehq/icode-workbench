import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Field } from './Field'

describe('Field', () => {
  it('associates hints and required state with the input', () => {
    const html = renderToStaticMarkup(
      createElement(Field, { label: 'Username', name: 'username', hint: '3-32 characters', required: true }),
    )
    expect(html).toContain('for="username"')
    expect(html).toContain('id="username"')
    expect(html).toContain('aria-describedby="username-hint"')
    expect(html).toContain('required=""')
    expect(html).toContain('aria-hidden="true">*</span>')
  })

  it('marks errors and replaces the hint association', () => {
    const html = renderToStaticMarkup(
      createElement(Field, {
        label: 'Password',
        name: 'password',
        hint: 'At least 12 characters',
        error: 'Password is required',
      }),
    )
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('aria-describedby="password-error"')
    expect(html).not.toContain('password-hint')
  })
})
