import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Form } from './Form'
import { Input } from '../Input/Input'

describe('Form', () => {
  it('binds a name, value and required mark', () => {
    const html = renderToStaticMarkup(
      createElement(
        Form,
        { initialValues: { username: 'admin' } },
        createElement(Form.Item, {
          name: 'username',
          label: 'Username',
          rules: [{ required: true }],
          children: createElement(Input, {}),
        }),
      ),
    )
    expect(html).toContain('for=')
    expect(html).toContain('name="username"')
    expect(html).toContain('value="admin"')
    expect(html).toContain('aria-required="true"')
    expect(html).toContain('*</span>')
  })
})
