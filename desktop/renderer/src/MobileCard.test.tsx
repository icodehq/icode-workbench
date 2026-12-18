import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileStatus } from '@shared/client/types/mobile'

const mobileApi = vi.hoisted(() => ({
  getMobileStatus: vi.fn(),
  enableMobile: vi.fn(),
  disableMobile: vi.fn(),
  createMobilePairing: vi.fn(),
  listMobileDevices: vi.fn(),
  renameMobileDevice: vi.fn(),
  revokeMobileDevice: vi.fn(),
}))
vi.mock('@shared/client/api/mobile', () => mobileApi)

import { MobileCard } from './MobileCard'

const disabled: MobileStatus = {
  enabled: false,
  listening: false,
  instanceId: 'ins_test',
  fingerprint: 'sha256:abc',
  endpoints: [],
  devices: [],
}

const enabled: MobileStatus = {
  enabled: true,
  listening: true,
  port: 6768,
  instanceId: 'ins_test',
  fingerprint: 'sha256:abc',
  endpoints: [{ name: 'Wi-Fi', address: '192.168.1.24:6768', url: 'https://192.168.1.24:6768' }],
  devices: [],
}

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.clearAllMocks()
})

async function renderCard() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root?.render(createElement(MobileCard)) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find(
    (entry) => entry.textContent?.trim() === label,
  )
}

describe('MobileCard', () => {
  it('enables mobile access and shows a pairing QR code', async () => {
    mobileApi.getMobileStatus.mockResolvedValue(disabled)
    mobileApi.enableMobile.mockResolvedValue(enabled)
    mobileApi.createMobilePairing.mockResolvedValue({
      pairing: {
        payload: '{"v":1}',
        qrDataUrl: 'data:image/png;base64,AAAA',
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
        endpoints: enabled.endpoints,
        fingerprint: 'sha256:abc',
      },
    })
    await renderCard()
    expect(container?.textContent).toContain('Mobile access is off')
    await act(async () => { button('Enable mobile access')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(mobileApi.enableMobile).toHaveBeenCalled()
    expect(mobileApi.createMobilePairing).toHaveBeenCalled()
    const image = container?.querySelector('img')
    expect(image?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(container?.textContent).toContain('192.168.1.24:6768')
  })

  it('lists paired devices and revokes one after confirmation', async () => {
    const withDevice: MobileStatus = {
      ...enabled,
      devices: [{
        id: 'dev_1',
        name: "Oliver's iPhone",
        platform: 'ios',
        appVersion: '0.1.0',
        publicKey: 'AAAA',
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        revokedAt: null,
        revoked: false,
      }],
    }
    mobileApi.getMobileStatus.mockResolvedValue(withDevice)
    mobileApi.revokeMobileDevice.mockResolvedValue({ ok: true })
    await renderCard()
    expect(container?.textContent).toContain("Oliver's iPhone")
    await act(async () => { button('Revoke')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    const confirm = Array.from(document.querySelectorAll('button')).filter(
      (entry) => entry.textContent?.trim() === 'Revoke device',
    )
    await act(async () => { confirm[confirm.length - 1]?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(mobileApi.revokeMobileDevice).toHaveBeenCalledWith('dev_1')
    expect(container?.textContent).toContain('Revoked')
  })
})
