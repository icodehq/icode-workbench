import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

import type { VoiceController } from './controller'
import { listAudioInputDevices } from './devices'
import type { VoiceDevice, VoiceModelStatus, VoiceOwner } from './types'

const VoiceContext = createContext<VoiceController | null>(null)

export function VoiceProvider({
  controller,
  children,
}: {
  controller: VoiceController | null
  children: ReactNode
}) {
  return <VoiceContext.Provider value={controller}>{children}</VoiceContext.Provider>
}

/** Null outside Electron or in a browser renderer with no voice bridge. */
export function useVoiceController(): VoiceController | null {
  return useContext(VoiceContext)
}

const noopSubscribe = (): (() => void) => () => undefined
const nullSnapshot = (): null => null

export function useVoiceModelStatus(): VoiceModelStatus | null {
  const controller = useVoiceController()
  return useSyncExternalStore(
    controller === null ? noopSubscribe : controller.subscribeModel,
    controller === null ? nullSnapshot : controller.getModelStatus,
    controller === null ? nullSnapshot : controller.getModelStatus,
  )
}

export function useVoiceActiveOwner(): VoiceOwner | null {
  const controller = useVoiceController()
  return useSyncExternalStore(
    controller === null ? noopSubscribe : controller.subscribeActive,
    controller === null ? nullSnapshot : controller.getActiveOwner,
    controller === null ? nullSnapshot : controller.getActiveOwner,
  )
}

export interface AudioInputDevicesState {
  devices: VoiceDevice[]
  loaded: boolean
  refresh: () => Promise<VoiceDevice[]>
}

/** Enumerate audio inputs and re-read them whenever the OS device list changes. */
export function useAudioInputDevices(controller: VoiceController | null): AudioInputDevicesState {
  const [devices, setDevices] = useState<VoiceDevice[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (controller === null) {
      setDevices([])
      setLoaded(false)
      return
    }
    let cancelled = false
    const refresh = async (): Promise<VoiceDevice[]> => {
      const next = await listAudioInputDevices(controller.getMediaDevices())
      if (!cancelled) {
        setDevices(next)
        setLoaded(true)
      }
      return next
    }
    void refresh()
    const mediaDevices = controller.getMediaDevices()
    const onDeviceChange = (): void => { void refresh() }
    try {
      mediaDevices?.addEventListener?.('devicechange', onDeviceChange)
    } catch {
      // Older/mocked mediaDevices implementations may not support listeners.
    }
    return () => {
      cancelled = true
      try {
        mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
      } catch {
        // Best effort.
      }
    }
  }, [controller])

  const refresh = async (): Promise<VoiceDevice[]> => {
    if (controller === null) return []
    const next = await listAudioInputDevices(controller.getMediaDevices())
    setDevices(next)
    setLoaded(true)
    return next
  }

  return { devices, loaded, refresh }
}
