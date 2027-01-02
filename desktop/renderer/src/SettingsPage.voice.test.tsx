import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceProvider } from '@shared/voice/context'
import { resetVoicePreferencesCacheForTests, VOICE_PREFERENCES_KEY } from '@shared/voice/preferences'
import { createFakeBridge, createVoiceTestHarness, makeVoiceModelStatus } from '@shared/voice/testing'

const api = vi.hoisted(() => ({
  listProviders: vi.fn(),
  listHosts: vi.fn(),
  listHarnesses: vi.fn(),
  getStorageInfo: vi.fn(),
  cleanupStorage: vi.fn(),
  moveStorage: vi.fn(),
  getMobileStatus: vi.fn(),
  enableMobile: vi.fn(),
  disableMobile: vi.fn(),
  createMobilePairing: vi.fn(),
  listMobileDevices: vi.fn(),
  renameMobileDevice: vi.fn(),
  revokeMobileDevice: vi.fn(),
}))

vi.mock('@shared/client/api/providers', () => ({ listProviders: api.listProviders }))
vi.mock('@shared/client/api/hosts', () => ({ listHosts: api.listHosts }))
vi.mock('@shared/client/api/harnesses', () => ({ listHarnesses: api.listHarnesses }))
vi.mock('@shared/client/api/storage', () => ({
  getStorageInfo: api.getStorageInfo,
  cleanupStorage: api.cleanupStorage,
  moveStorage: api.moveStorage,
}))
vi.mock('@shared/client/api/mobile', () => ({
  getMobileStatus: api.getMobileStatus,
  enableMobile: api.enableMobile,
  disableMobile: api.disableMobile,
  createMobilePairing: api.createMobilePairing,
  listMobileDevices: api.listMobileDevices,
  renameMobileDevice: api.renameMobileDevice,
  revokeMobileDevice: api.revokeMobileDevice,
}))

import { SettingsPage } from './SettingsPage'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  resetVoicePreferencesCacheForTests()
  window.localStorage.removeItem(VOICE_PREFERENCES_KEY)
  api.listProviders.mockResolvedValue({ providers: [] })
  api.listHosts.mockResolvedValue({ hosts: [] })
  api.listHarnesses.mockResolvedValue({ harnesses: [] })
  api.getStorageInfo.mockRejectedValue(new Error('no host'))
  api.getMobileStatus.mockRejectedValue(new Error('offline'))
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.clearAllMocks()
})

async function renderSettings(voice: ReturnType<typeof createVoiceTestHarness> | null): Promise<void> {
  if (voice !== null) await voice.ready
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(
      VoiceProvider,
      {
        controller: voice?.controller ?? null,
        children: createElement(SettingsPage, {
          hostId: null,
          onOpenProviders: vi.fn(),
        }),
      },
    ))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
}

describe('SettingsPage voice card placement', () => {
  it('renders the Voice input card between Language and Agents & Providers when the bridge exists', async () => {
    const voice = createVoiceTestHarness({
      bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })),
    })
    await renderSettings(voice)
    const headings = Array.from(container?.querySelectorAll('h2') ?? []).map((node) => node.textContent)
    const language = headings.indexOf('Language')
    const voiceIndex = headings.indexOf('Voice input')
    const agents = headings.indexOf('Agents & Providers')
    expect(language).toBeGreaterThanOrEqual(0)
    expect(voiceIndex).toBe(language + 1)
    expect(agents).toBe(voiceIndex + 1)
    expect(container?.textContent).toContain('Enable voice input')
    expect(container?.textContent).toContain('Ready (4.0 KB)')
  })

  it('omits the Voice input card outside Electron', async () => {
    await renderSettings(null)
    expect(container?.textContent).not.toContain('Voice input')
    expect(container?.textContent).toContain('Language')
  })
})
