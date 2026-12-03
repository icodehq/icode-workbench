import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Tabs } from './Tabs'

describe('Tabs', () => {
  it('renders the controlled active tab and panel', () => {
    const html = renderToStaticMarkup(
      createElement(Tabs, {
        items: [
          { key: 'sessions', label: 'Sessions', children: 'Sessions panel' },
          { key: 'settings', label: 'Settings', children: 'Settings panel' },
        ],
        activeKey: 'settings',
      }),
    )
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('Settings panel')
    expect(html).not.toContain('Sessions panel')
  })
})
