import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProvidersPage } from './ProvidersPage'

const providers = [
  {
    id: 'prv_relay',
    harness: 'claude',
    name: 'Relay One',
    baseUrl: 'https://relay.example.com',
    model: 'claude-opus-5-5',
    authStyle: 'auth_token',
    hasKey: true,
  },
  {
    id: 'prv_direct',
    harness: 'claude',
    name: 'Direct',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-5',
    authStyle: 'api_key',
    hasKey: true,
  },
]

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('ProvidersPage', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/v1/providers') return jsonResponse({ providers })
      throw new Error(`unexpected request: ${String(input)}`)
    }))
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  async function render() {
    await act(async () => {
      root.render(createElement(ProvidersPage))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  function click(label: string) {
    const button = Array.from(document.querySelectorAll('button')).find(
      (entry) => entry.textContent?.trim() === label,
    )
    expect(button).not.toBeUndefined()
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  it('lists providers by agent and marks the session default', async () => {
    await render()

    expect(document.body.textContent).toContain('Relay One')
    expect(document.body.textContent).toContain('Direct')
    expect(document.body.textContent).toContain('For new sessions')
    expect(document.body.textContent).toContain('No provider configured')
  })

  it('remembers a different provider for new sessions', async () => {
    await render()

    await act(async () => {
      click('Use for new sessions')
    })

    expect(window.localStorage.getItem('icode.web.provider.default')).toContain('prv_direct')
    expect(document.body.textContent).toContain('For new sessions')
  })
})
