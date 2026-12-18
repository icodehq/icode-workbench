import { request } from './client'
import type { MobileStatus, MobileDevice, MobilePairing } from '../types/mobile'

export function getMobileStatus(): Promise<MobileStatus> {
  return request<MobileStatus>('/v1/mobile/status')
}

export function enableMobile(): Promise<MobileStatus> {
  return request<MobileStatus>('/v1/mobile/enable', { method: 'POST' })
}

export function disableMobile(): Promise<MobileStatus> {
  return request<MobileStatus>('/v1/mobile/disable', { method: 'POST' })
}

export function createMobilePairing(): Promise<{ pairing: MobilePairing }> {
  return request<{ pairing: MobilePairing }>('/v1/mobile/pairing', { method: 'POST' })
}

export function listMobileDevices(): Promise<{ devices: MobileDevice[] }> {
  return request<{ devices: MobileDevice[] }>('/v1/mobile/devices')
}

export function renameMobileDevice(deviceId: string, name: string): Promise<{ device: MobileDevice }> {
  return request<{ device: MobileDevice }>(`/v1/mobile/devices/${encodeURIComponent(deviceId)}`, {
    method: 'PATCH',
    body: { name },
  })
}

export function revokeMobileDevice(deviceId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/v1/mobile/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
  })
}
