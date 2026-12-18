import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslSnapshot } from './shell'
import { WslHostsCard } from './WslHostsCard'

const baseSnapshot: WslSnapshot = {
  supported: true,
  guestAvailable: true,
  error: null,
  distros: [
    { name: 'Ubuntu-26.04', state: 'Stopped', version: 2, default: true },
    { name: 'Debian', state: 'Stopped', version: 2, default: false },
  ],
  hosts: [],
}

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  delete (window as unknown as { icodeShell?: unknown }).icodeShell
})

function installWslApi(overrides: Partial<{
  snapshot: () => Promise<WslSnapshot | null>
  refresh: () => Promise<WslSnapshot | null>
  add: (distro: string) => Promise<WslSnapshot | null>
  remove: (distro: string) => Promise<WslSnapshot | null>
  retry: (distro: string) => Promise<WslSnapshot | null>
}> = {}) {
  const api = {
    snapshot: overrides.snapshot ?? vi.fn().mockResolvedValue(baseSnapshot),
    refresh: overrides.refresh ?? vi.fn().mockResolvedValue(baseSnapshot),
    add: overrides.add ?? vi.fn().mockResolvedValue(baseSnapshot),
    remove: overrides.remove ?? vi.fn().mockResolvedValue(baseSnapshot),
    retry: overrides.retry ?? vi.fn().mockResolvedValue(baseSnapshot),
    removeByHostId: vi.fn().mockResolvedValue(false),
    onChanged: vi.fn().mockReturnValue(() => undefined),
  }
  Object.defineProperty(window, 'icodeShell', {
    configurable: true,
    value: { platform: 'win32', wsl: api },
  })
  return api
}

async function renderCard(props: Parameters<typeof WslHostsCard>[0] = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(WslHostsCard, props))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find(
    (entry) => entry.textContent?.trim() === label,
  )
}

describe('WslHostsCard', () => {
  it('hides itself when the shell is not Windows', async () => {
    installWslApi({
      snapshot: vi.fn().mockResolvedValue({
        ...baseSnapshot,
        supported: false,
        distros: [],
      }),
    })
    await renderCard()
    expect(container?.textContent).toBe('')
  })

  it('lists detected distributions and adds one from the dialog', async () => {
    const added: WslSnapshot = {
      ...baseSnapshot,
      hosts: [{
        distro: 'Ubuntu-26.04',
        name: 'Ubuntu-26.04 (WSL)',
        hostId: 'hst_wsl',
        online: false,
        bridge: 'starting',
        error: null,
        autoAdded: false,
      }],
    }
    let current = baseSnapshot
    const add = vi.fn(async () => {
      current = added
      return added
    })
    const api = installWslApi({
      snapshot: vi.fn(async () => current),
      refresh: vi.fn(async () => current),
      add,
    })
    const onHostsChanged = vi.fn()
    await renderCard({ onHostsChanged })

    expect(container?.textContent).toContain('No WSL hosts added yet.')
    await act(async () => { button('Add WSL host')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(document.body.textContent).toContain('Ubuntu-26.04')
    expect(document.body.textContent).toContain('Default')

    await act(async () => { button('Add')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(add).toHaveBeenCalledWith('Ubuntu-26.04')
    expect(onHostsChanged).toHaveBeenCalled()
    expect(api.onChanged).toHaveBeenCalled()
    expect(container?.textContent).toContain('Ubuntu-26.04 (WSL)')
    expect(container?.textContent).toContain('Starting…')
  })

  it('shows a bridge error and retries it', async () => {
    const failed: WslSnapshot = {
      ...baseSnapshot,
      hosts: [{
        distro: 'Ubuntu-26.04',
        name: 'Ubuntu-26.04 (WSL)',
        hostId: 'hst_wsl',
        online: false,
        bridge: 'error',
        error: 'wslbridge: start guest failed',
        autoAdded: true,
      }],
    }
    const retry = vi.fn().mockResolvedValue({
      ...failed,
      hosts: [{ ...failed.hosts[0]!, bridge: 'starting', error: null }],
    })
    installWslApi({
      snapshot: vi.fn().mockResolvedValue(failed),
      refresh: vi.fn().mockResolvedValue(failed),
      retry,
    })
    await renderCard()
    expect(container?.textContent).toContain('wslbridge: start guest failed')
    expect(container?.textContent).toContain('Error')
    await act(async () => { button('Retry')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(retry).toHaveBeenCalledWith('Ubuntu-26.04')
    expect(container?.textContent).toContain('Starting…')
  })

  it('confirms removal and reports the removed host id', async () => {
    const withHost: WslSnapshot = {
      ...baseSnapshot,
      hosts: [{
        distro: 'Ubuntu-26.04',
        name: 'Ubuntu-26.04 (WSL)',
        hostId: 'hst_wsl',
        online: true,
        bridge: 'running',
        error: null,
        autoAdded: false,
      }],
    }
    const remove = vi.fn().mockResolvedValue({ ...withHost, hosts: [] })
    installWslApi({
      snapshot: vi.fn().mockResolvedValue(withHost),
      refresh: vi.fn().mockResolvedValue(withHost),
      remove,
    })
    const onHostRemoved = vi.fn()
    await renderCard({ onHostRemoved })
    expect(container?.textContent).toContain('Online')
    await act(async () => { button('Remove')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    const confirm = Array.from(document.querySelectorAll('button')).filter(
      (entry) => entry.textContent?.trim() === 'Remove',
    )
    await act(async () => { confirm[confirm.length - 1]?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(remove).toHaveBeenCalledWith('Ubuntu-26.04')
    expect(onHostRemoved).toHaveBeenCalledWith('hst_wsl')
  })
})
