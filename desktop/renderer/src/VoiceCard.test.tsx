import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceProvider } from '@shared/voice/context'
import {
  resetVoicePreferencesCacheForTests,
  VOICE_PREFERENCES_KEY,
  getVoicePreferencesSnapshot,
} from '@shared/voice/preferences'
import {
  createFakeBridge,
  createFakeEngine,
  createFakeMediaDevices,
  createVoiceTestHarness,
  makeSilencePcm,
  makeSpeechPcm,
  makeVoiceModelStatus,
  waitForCondition,
  type VoiceTestHarness,
  type VoiceTestHarnessOptions,
} from '@shared/voice/testing'
import { VoiceError } from '@shared/voice/types'
import { VoiceCard } from './VoiceCard'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  resetVoicePreferencesCacheForTests()
  window.localStorage.removeItem(VOICE_PREFERENCES_KEY)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  delete (window as unknown as { icodeShell?: unknown }).icodeShell
  vi.restoreAllMocks()
})

async function flush(ms = 20): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
}

async function renderCard(harness: VoiceTestHarness | null): Promise<void> {
  if (harness !== null) await harness.ready
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(
      VoiceProvider,
      { controller: harness?.controller ?? null, children: createElement(VoiceCard) },
    ))
  })
  await flush()
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(container?.querySelectorAll('button') ?? []).find(
    (entry) => entry.textContent?.trim() === label,
  )
}

function checkbox(): HTMLInputElement {
  const input = container?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (input === null || input === undefined) throw new Error('checkbox missing')
  return input
}

function selects(): HTMLSelectElement[] {
  return Array.from(container?.querySelectorAll('select') ?? [])
}

function changeSelect(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  setter?.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function click(element: HTMLButtonElement | HTMLInputElement | undefined): Promise<void> {
  if (element === undefined) throw new Error('element missing')
  await act(async () => { element.click() })
  await flush()
}

function harness(options: VoiceTestHarnessOptions = {}): VoiceTestHarness {
  return createVoiceTestHarness({
    bridge: createFakeBridge(makeVoiceModelStatus()),
    ...options,
  })
}

describe('VoiceCard', () => {
  it('renders nothing without the Electron voice bridge', async () => {
    await renderCard(null)
    expect(container?.textContent).toBe('')
  })

  it('toggles voice input on/off, persists the preference and disables tests', async () => {
    const test = harness()
    await renderCard(test)
    expect(checkbox().checked).toBe(true)
    await click(checkbox())
    expect(getVoicePreferencesSnapshot().enabled).toBe(false)
    expect(JSON.parse(window.localStorage.getItem(VOICE_PREFERENCES_KEY) ?? '{}').enabled).toBe(false)
    expect(button('Test input device')?.disabled).toBe(true)
    expect(button('Test voice model')?.disabled).toBe(true)
    expect(container?.textContent).toContain('Enable voice input to run tests.')
    await click(checkbox())
    expect(getVoicePreferencesSnapshot().enabled).toBe(true)
    expect(button('Test input device')?.disabled).toBe(false)
  })

  it('lists device placeholders, persists selection and falls back when a device disappears', async () => {
    const media = createFakeMediaDevices([
      { kind: 'audioinput', deviceId: 'default', label: 'Default' },
      { kind: 'audioinput', deviceId: 'mic-1', label: '' },
      { kind: 'audioinput', deviceId: 'mic-2', label: 'USB Mic' },
    ])
    const test = harness({ media })
    await renderCard(test)
    const deviceSelect = selects()[0]!
    expect(Array.from(deviceSelect.options).map((option) => option.textContent)).toEqual([
      'System default',
      'Microphone 1',
      'USB Mic',
    ])
    await act(async () => { changeSelect(deviceSelect, 'mic-2') })
    await flush()
    expect(getVoicePreferencesSnapshot()).toMatchObject({ deviceId: 'mic-2', deviceLabel: 'USB Mic' })

    media.setDevices([{ kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in' }])
    await act(async () => { media.emitDeviceChange() })
    await flush()
    expect(Array.from(selects()[0]!.options).map((option) => option.textContent)).toEqual([
      'System default',
      'Built-in',
    ])
    expect(getVoicePreferencesSnapshot().deviceId).toBe('')
    expect(container?.textContent).toContain('The selected microphone is unavailable. Switched to System default.')
  })

  it('falls back on load when the saved device is already gone', async () => {
    window.localStorage.setItem(VOICE_PREFERENCES_KEY, JSON.stringify({
      enabled: true,
      deviceId: 'gone',
      deviceLabel: 'Gone Mic',
      language: 'auto',
    }))
    resetVoicePreferencesCacheForTests()
    const test = harness()
    await renderCard(test)
    expect(getVoicePreferencesSnapshot().deviceId).toBe('')
    expect(container?.textContent).toContain('The selected microphone is unavailable. Switched to System default.')
  })

  it('selects language and persists it', async () => {
    const test = harness()
    await renderCard(test)
    const languageSelect = selects()[1]!
    expect(Array.from(languageSelect.options).map((option) => option.textContent)).toEqual([
      'Auto',
      'Chinese',
      'English',
    ])
    await act(async () => { changeSelect(languageSelect, 'zh') })
    await flush()
    expect(getVoicePreferencesSnapshot().language).toBe('zh')
  })

  it('tests the selected input device with a live level bar and releases the microphone', async () => {
    const media = createFakeMediaDevices()
    const test = harness({ media, deviceTestDurationMs: 180 })
    test.audio.levelByte = 200
    await renderCard(test)
    await act(async () => { changeSelect(selects()[0]!, 'mic-2') })
    await flush()
    await click(button('Test input device'))
    expect(button('Stop test')).toBeDefined()
    expect(container?.querySelector('[role="progressbar"]')).not.toBeNull()
    await waitForCondition(() => {
      const bar = container?.querySelector('[role="progressbar"]')
      return Number(bar?.getAttribute('aria-valuenow') ?? '0') > 40
    })
    await flush(200)
    expect(container?.textContent).toContain('Microphone is working.')
    expect(media.allTracks.length).toBeGreaterThan(0)
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(test.audio.closedContexts).toBeGreaterThan(0)
    expect(media.requests[0]?.audio).toMatchObject({ deviceId: { exact: 'mic-2' } })
  })

  it('stops a manual device test and reports silence, permission and missing-device errors', async () => {
    const manual = harness({ deviceTestDurationMs: 5000 })
    manual.audio.levelByte = 200
    await renderCard(manual)
    await click(button('Test input device'))
    await waitForCondition(() => manual.audio.contexts > 0)
    await flush(100)
    await click(button('Stop test'))
    expect(container?.textContent).toContain('Microphone is working.')
    expect(manual.media.allTracks.every((track) => track.stopped)).toBe(true)

    const silent = harness({ deviceTestDurationMs: 120, media: createFakeMediaDevices() })
    silent.audio.levelByte = 128
    await renderCard(silent)
    await click(button('Test input device'))
    await flush(180)
    expect(container?.textContent).toContain('No sound was detected. Check the selected microphone and try again.')
    expect(button('Test input device')?.disabled).toBe(false)

    const denied = harness({ media: createFakeMediaDevices() })
    denied.media.getUserMediaImpl = async () => {
      const error = new Error('denied')
      error.name = 'NotAllowedError'
      throw error
    }
    await renderCard(denied)
    await click(button('Test input device'))
    expect(container?.textContent).toContain('Microphone access was denied. Allow microphone access in system settings and try again.')
    expect(button('Test input device')?.disabled).toBe(false)

    const missing = harness({ media: createFakeMediaDevices() })
    missing.media.getUserMediaImpl = async () => {
      const error = new Error('missing')
      error.name = 'NotFoundError'
      throw error
    }
    await renderCard(missing)
    await click(button('Test input device'))
    expect(container?.textContent).toContain('No microphone was found. Connect one and try again.')
  })

  it('falls back to the system default with a notice when the selected device fails to open', async () => {
    const media = createFakeMediaDevices()
    media.getUserMediaImpl = async (constraints) => {
      const audio = constraints.audio as MediaTrackConstraints
      if (audio.deviceId !== undefined) {
        const error = new Error('overconstrained')
        error.name = 'OverconstrainedError'
        throw error
      }
      const track = { stopped: false, stop() { this.stopped = true } }
      media.allTracks.push(track)
      return { getTracks: () => [track] } as unknown as MediaStream
    }
    const test = harness({ media, deviceTestDurationMs: 120 })
    test.audio.levelByte = 200
    await renderCard(test)
    await act(async () => { changeSelect(selects()[0]!, 'mic-1') })
    await flush()
    await click(button('Test input device'))
    await flush(180)
    expect(container?.textContent).toContain('Selected microphone was unavailable. Switched to System default.')
    expect(getVoicePreferencesSnapshot().deviceId).toBe('')
  })

  it('releases the microphone when the settings page unmounts mid-test', async () => {
    const test = harness({ deviceTestDurationMs: 5000 })
    await renderCard(test)
    await click(button('Test input device'))
    await waitForCondition(() => test.media.allTracks.length > 0)
    await act(async () => { root?.unmount() })
    root = null
    expect(test.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(test.audio.closedContexts).toBeGreaterThan(0)
  })

  it('shows model phases, progress, cancel, delete, retry and update-required states', async () => {
    const notDownloaded = harness()
    await renderCard(notDownloaded)
    expect(container?.textContent).toContain('Not downloaded (about 4.0 KB)')
    expect(container?.textContent).toContain('Download the model first to test recognition.')
    expect(button('Test voice model')?.disabled).toBe(true)
    expect(notDownloaded.bridge.downloadCalls).toBe(0)

    notDownloaded.bridge.downloadImpl = () => new Promise(() => undefined)
    await click(button('Download model'))
    expect(notDownloaded.bridge.downloadCalls).toBe(1)
    await act(async () => {
      notDownloaded.bridge.emit(makeVoiceModelStatus({ phase: 'downloading', downloadedBytes: 2048, percent: 50 }))
    })
    await flush()
    expect(container?.textContent).toContain('Downloading 50%')
    expect(container?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('50')
    expect(button('Cancel')).toBeDefined()
    expect(container?.textContent).toContain('Downloading model… 50%')
    notDownloaded.bridge.cancelImpl = async () => {
      const reset = makeVoiceModelStatus()
      notDownloaded.bridge.emit(reset)
      return reset
    }
    await click(button('Cancel'))
    expect(notDownloaded.bridge.cancelCalls).toBe(1)
    expect(container?.textContent).toContain('Not downloaded (about 4.0 KB)')

    const ready = createVoiceTestHarness({
      bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })),
    })
    await renderCard(ready)
    expect(container?.textContent).toContain('Ready (4.0 KB)')
    expect(button('Test voice model')?.disabled).toBe(false)
    expect(button('Delete model')).toBeDefined()
    ready.bridge.removeImpl = async () => {
      const reset = makeVoiceModelStatus()
      ready.bridge.emit(reset)
      return reset
    }
    await click(button('Delete model'))
    expect(ready.bridge.removeCalls).toBe(1)
    expect(container?.textContent).toContain('Not downloaded (about 4.0 KB)')

    const update = createVoiceTestHarness({
      bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'update-required' })),
    })
    await renderCard(update)
    expect(container?.textContent).toContain('Update required')
    expect(button('Update model')).toBeDefined()
    expect(button('Delete model')).toBeDefined()

    const failed = createVoiceTestHarness({
      bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'error', error: 'HTTP 503 for config.json' })),
    })
    failed.bridge.downloadImpl = async () => {
      const retryState = makeVoiceModelStatus({ phase: 'error', error: 'still failing' })
      failed.bridge.emit(retryState)
      return retryState
    }
    await renderCard(failed)
    expect(container?.textContent).toContain('Download failed')
    expect(container?.textContent).toContain('HTTP 503 for config.json')
    await click(button('Retry'))
    expect(failed.bridge.downloadCalls).toBe(1)
  })

  it('runs the model test with recording timer, transcript, timing, copy and retest', async () => {
    const writeText = vi.fn().mockResolvedValue(true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'linux', clipboard: { writeText } },
    })
    const engine = createFakeEngine({ resultText: 'hello transcript', inferenceMs: 420 })
    const test = harness({ bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })), engine, modelTestMaxDurationMs: 5000 })
    test.audio.decodedPcm = makeSpeechPcm(1.2)
    await renderCard(test)
    await click(button('Test voice model'))
    expect(button('Stop recording')).toBeDefined()
    expect(container?.textContent).toContain('Recording…')
    expect(container?.textContent).toContain('Up to 15 seconds')
    expect(container?.querySelector('.animate-pulse')).not.toBeNull()
    expect(test.media.allTracks.some((track) => !track.stopped)).toBe(true)
    await click(button('Stop recording'))
    await flush()
    expect(container?.textContent).toContain('hello transcript')
    expect(container?.textContent).toContain('0.4s · 0.3×')
    expect(container?.textContent).toContain('Not inserted into any chat or draft.')
    expect(test.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(test.engine.requests[0]?.language).toBe('auto')
    await click(button('Copy transcript'))
    expect(writeText).toHaveBeenCalledWith('hello transcript')
    expect(button('Copied')).toBeDefined()
    await click(button('Test again'))
    expect(button('Stop recording')).toBeDefined()
  })

  it('auto-stops a model test at the 15 second limit option', async () => {
    const engine = createFakeEngine({ resultText: 'auto stopped text' })
    const test = harness({
      bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })),
      engine,
      modelTestMaxDurationMs: 40,
    })
    await renderCard(test)
    await click(button('Test voice model'))
    await waitForCondition(() => container?.textContent?.includes('auto stopped text') === true)
    expect(test.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('reports model test no-speech, permission and model-load errors with retry', async () => {
    const silent = harness({ bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })) })
    silent.audio.decodedPcm = makeSilencePcm(1)
    await renderCard(silent)
    await click(button('Test voice model'))
    await click(button('Stop recording'))
    await flush()
    expect(container?.textContent).toContain('No speech was detected.')
    expect(silent.engine.requests).toHaveLength(0)
    expect(button('Retry')).toBeDefined()
    await click(button('Retry'))
    expect(button('Stop recording')).toBeDefined()

    const denied = harness({ bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })) })
    denied.media.getUserMediaImpl = async () => {
      const error = new Error('denied')
      error.name = 'NotAllowedError'
      throw error
    }
    await renderCard(denied)
    await click(button('Test voice model'))
    await flush()
    expect(container?.textContent).toContain('Microphone access was denied. Allow microphone access in system settings and try again.')

    const engine = createFakeEngine({
      resultText: 'recovered',
      failNext: new VoiceError('model-load-failed', 'boom'),
    })
    const loadFail = createVoiceTestHarness({ bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })), engine })
    await renderCard(loadFail)
    await click(button('Test voice model'))
    await click(button('Stop recording'))
    await flush()
    expect(container?.textContent).toContain('The voice model could not be loaded.')
    expect(button('Retry')).toBeDefined()
    await click(button('Retry'))
    await flush()
    expect(container?.textContent).toContain('recovered')
    expect(engine.requests).toHaveLength(2)
  })

  it('enforces a single voice session across settings tests and the composer', async () => {
    const test = harness({ deviceTestDurationMs: 5000 })
    await renderCard(test)
    await click(button('Test input device'))
    expect(button('Test voice model')?.disabled).toBe(true)
    expect(() => test.controller.startVoice('composer', { deviceId: '', language: 'auto' })).toThrowError(VoiceError)
    await click(button('Stop test'))

    const composerSession = test.controller.startVoice('composer', { deviceId: '', language: 'auto' })
    await waitForCondition(() => container?.textContent?.includes('Another voice session is already running.') === true)
    expect(button('Test input device')?.disabled).toBe(true)
    expect(button('Test voice model')?.disabled).toBe(true)
    composerSession.cancel()
    await flush()
    expect(button('Test input device')?.disabled).toBe(false)
  })

  it('releases an active model-test recording when the page unmounts', async () => {
    const engine = createFakeEngine({ manual: true })
    const test = harness({ bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })), engine, modelTestMaxDurationMs: 5000 })
    await renderCard(test)
    await click(button('Test voice model'))
    await waitForCondition(() => test.media.allTracks.length > 0)
    await act(async () => { root?.unmount() })
    root = null
    expect(test.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(test.audio.closedContexts).toBeGreaterThan(0)
  })
})
