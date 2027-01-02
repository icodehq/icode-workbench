import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@shared/client/types/session'
import type { Harness } from '@shared/client/types/harness'
import type { ChatSessionStore } from '@shared/chat/store'
import { VoiceProvider } from '@shared/voice/context'
import { resetVoicePreferencesCacheForTests, updateVoicePreferences } from '@shared/voice/preferences'
import {
  createFakeBridge,
  createFakeEngine,
  createFakeMediaDevices,
  createVoiceTestHarness,
  makeSilencePcm,
  makeVoiceModelStatus,
  waitForCondition,
} from '@shared/voice/testing'
import { VoiceError } from '@shared/voice/types'
import { ChatComposer, type ChatComposerHandle } from './ChatComposer'

let root: Root | null = null
let container: HTMLDivElement | null = null

const session: Session = {
  id: 'ses_1',
  worktreeId: 'wt_1',
  title: 'Worktree chat',
  harness: 'claude',
  providerId: '',
  permissionMode: 'full-access',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const harness: Harness = {
  id: 'claude',
  label: 'Claude Code',
  group: 'cli',
  status: 'available',
  capabilities: {
    hook: false,
    program: false,
    title: false,
    plugin: false,
    chat: true,
    chatPermissionModes: ['full-access'],
    chatSteer: false,
    chatImages: false,
    chatCommands: false,
  },
}

interface ChatStoreStub {
  sendPrompt: ReturnType<typeof vi.fn>
  uploadAttachment: ReturnType<typeof vi.fn>
  deleteAttachment: ReturnType<typeof vi.fn>
  getSnapshot: ReturnType<typeof vi.fn>
  steerActive: ReturnType<typeof vi.fn>
  cancelActive: ReturnType<typeof vi.fn>
}

function createStore(): ChatStoreStub {
  return {
    sendPrompt: vi.fn().mockResolvedValue('turn_1'),
    uploadAttachment: vi.fn(),
    deleteAttachment: vi.fn(),
    getSnapshot: vi.fn(() => ({ queue: [] })),
    steerActive: vi.fn().mockResolvedValue(undefined),
    cancelActive: vi.fn().mockResolvedValue(undefined),
  }
}

const translate = (key: string, vars?: Record<string, string | number>): string => {
  if (vars === undefined) return key
  return key.replace(/\{(\w+)\}/gu, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]))
}

function readyBridge() {
  return createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
}

function voiceHarness(options: {
  engine?: ReturnType<typeof createFakeEngine>
  media?: ReturnType<typeof createFakeMediaDevices>
  bridge?: ReturnType<typeof createFakeBridge>
  audio?: ReturnType<typeof createVoiceTestHarness>['audio']
  openSettings?: () => void
} = {}) {
  return createVoiceTestHarness({
    bridge: options.bridge ?? readyBridge(),
    media: options.media,
    engine: options.engine,
    audio: options.audio,
    openSettings: options.openSettings,
    recordingMaxDurationMs: 5000,
  })
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  resetVoicePreferencesCacheForTests()
  window.localStorage.clear()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.restoreAllMocks()
})

async function flush(ms = 20): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(container?.querySelectorAll('button') ?? []).find(
    (entry) => entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label,
  )
}

function voiceButton(): HTMLButtonElement | undefined {
  return container?.querySelector<HTMLButtonElement>('[data-composer-voice-button]') ?? undefined
}

function textarea(): HTMLTextAreaElement {
  const input = container?.querySelector<HTMLTextAreaElement>('textarea')
  if (input === null || input === undefined) throw new Error('textarea missing')
  return input
}

function setTextareaValue(value: string, start = value.length, end = start): void {
  const input = textarea()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.setSelectionRange(start, end)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function keydown(element: Element, key: string): void {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

interface SessionRenderProps {
  hostId?: string
  sessionId?: string
  visible?: boolean
  needsYou?: boolean
  terminal?: boolean
  store?: ChatStoreStub
  voice?: ReturnType<typeof createVoiceTestHarness> | null
  ref?: ReturnType<typeof createRef<ChatComposerHandle>>
}

async function disposeCurrentRender(): Promise<void> {
  if (root !== null) {
    await act(async () => { root?.unmount() })
    root = null
  }
  container?.remove()
  container = null
}

async function renderSession(props: SessionRenderProps = {}): Promise<ChatStoreStub> {
  await disposeCurrentRender()
  const store = props.store ?? createStore()
  const voice = props.voice === undefined ? null : props.voice
  if (voice !== null) await voice.ready
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(
      VoiceProvider,
      { controller: voice?.controller ?? null },
      createElement(ChatComposer, {
        ref: props.ref,
        hostId: props.hostId ?? 'hst_1',
        sessionId: props.sessionId ?? 'ses_1',
        session: { ...session, id: props.sessionId ?? 'ses_1' },
        harness,
        busy: false,
        needsYou: props.needsYou ?? false,
        terminal: props.terminal ?? false,
        visible: props.visible ?? true,
        attachments: [],
        store: store as unknown as ChatSessionStore,
        translate,
        onSnapshotRefresh: vi.fn(),
        onRevealLatest: vi.fn(),
      }),
    ))
  })
  await flush()
  return store
}

async function rerenderSession(props: SessionRenderProps, store: ChatStoreStub): Promise<void> {
  const voice = props.voice ?? null
  await act(async () => {
    root?.render(createElement(
      VoiceProvider,
      { controller: voice?.controller ?? null },
      createElement(ChatComposer, {
        ref: props.ref,
        hostId: props.hostId ?? 'hst_1',
        sessionId: props.sessionId ?? 'ses_1',
        session: { ...session, id: props.sessionId ?? 'ses_1' },
        harness,
        busy: false,
        needsYou: props.needsYou ?? false,
        terminal: props.terminal ?? false,
        visible: props.visible ?? true,
        attachments: [],
        store: store as unknown as ChatSessionStore,
        translate,
        onSnapshotRefresh: vi.fn(),
        onRevealLatest: vi.fn(),
      }),
    ))
  })
  await flush()
}

function roomProps(
  groupId = 'grp_1',
  onSubmit = vi.fn().mockResolvedValue(true),
  visible?: boolean,
) {
  return {
    room: {
      groupId,
      roomName: 'Release room',
      members: [],
      disabled: false,
      disabledReason: null,
      translate,
    },
    transport: {
      submit: onSubmit,
      uploadAttachment: vi.fn(),
      deleteAttachment: vi.fn(),
      previewUrl: vi.fn(() => ''),
    },
    ...(visible === undefined ? {} : { visible }),
  }
}

interface RoomRenderOptions {
  ref?: ReturnType<typeof createRef<ChatComposerHandle>>
  groupId?: string
  visible?: boolean
  onSubmit?: ReturnType<typeof vi.fn>
}

async function renderRoom(
  voice: ReturnType<typeof createVoiceTestHarness>,
  options: RoomRenderOptions = {},
): Promise<{
  onSubmit: ReturnType<typeof vi.fn>
  rerender: (next?: { visible?: boolean; groupId?: string }) => Promise<void>
}> {
  await disposeCurrentRender()
  await voice.ready
  const onSubmit = options.onSubmit ?? vi.fn().mockResolvedValue(true)
  let current = { groupId: options.groupId, visible: options.visible }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const render = async (): Promise<void> => {
    const props = { ...roomProps(current.groupId, onSubmit, current.visible), ref: options.ref }
    await act(async () => {
      root?.render(createElement(
        VoiceProvider,
        { controller: voice.controller },
        createElement(ChatComposer, props),
      ))
    })
    await flush()
  }
  await render()
  return {
    onSubmit,
    rerender: async (next = {}) => {
      current = { ...current, ...next }
      await render()
    },
  }
}

describe('ChatComposer voice entry', () => {
  it('hides the microphone without an Electron voice bridge or when disabled', async () => {
    await renderSession({ voice: null })
    expect(voiceButton()).toBeUndefined()
    expect(button('Voice input')).toBeUndefined()

    const voice = voiceHarness()
    await renderSession({ voice })
    expect(voiceButton()).toBeDefined()
    expect(voiceButton()?.getAttribute('aria-label')).toBe('Voice input')

    await act(async () => { updateVoicePreferences({ enabled: false }) })
    await flush()
    expect(voiceButton()).toBeUndefined()
    await act(async () => { updateVoicePreferences({ enabled: true }) })
    await flush()
    expect(voiceButton()).toBeDefined()
  })

  it('records, blocks sending, cancels with Escape and releases the microphone', async () => {
    const voice = voiceHarness()
    await renderSession({ voice })
    await act(async () => { setTextareaValue('draft text') })
    expect(button('Send')?.disabled).toBe(false)

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(voiceButton()?.getAttribute('aria-label')).toBe('Stop recording')
    expect(voiceButton()?.getAttribute('aria-pressed')).toBe('true')
    expect(button('Send')?.disabled).toBe(true)
    expect(voice.media.allTracks.some((track) => !track.stopped)).toBe(true)

    await act(async () => { keydown(textarea(), 'Enter') })
    expect(voice.media.allTracks.length).toBe(1)
    expect(voice.engine.requests).toHaveLength(0)

    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
    expect(container?.textContent).not.toContain('Recording…')
    expect(voiceButton()?.getAttribute('aria-label')).toBe('Voice input')
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(textarea().value).toBe('draft text')
    expect(button('Send')?.disabled).toBe(false)
  })

  it('inserts the transcript at the caret without sending, and blocks Enter while transcribing', async () => {
    const engine = createFakeEngine({ manual: true, resultText: 'voice text', inferenceMs: 400 })
    const voice = voiceHarness({ engine })
    const ref = createRef<ChatComposerHandle>()
    const store = await renderSession({ voice, ref })
    await act(async () => { setTextareaValue('check: ', 7, 7) })

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Transcribing…') === true)
    expect(button('Send')?.disabled).toBe(true)
    await act(async () => { keydown(textarea(), 'Enter') })
    expect(store.sendPrompt).not.toHaveBeenCalled()
    expect(voice.engine.requests).toHaveLength(1)
    expect(voice.engine.requests[0]?.language).toBe('auto')

    await act(async () => { engine.resolveNext() })
    await flush()
    expect(textarea().value).toBe('check: voice text')
    expect(textarea().selectionStart).toBe('check: voice text'.length)
    expect(document.activeElement).toBe(textarea())
    expect(store.sendPrompt).not.toHaveBeenCalled()
    expect(container?.textContent).not.toContain('Transcribing…')
    expect(button('Send')?.disabled).toBe(false)

    await act(async () => {
      setTextareaValue('replace me', 0, 7)
    })
    expect(ref.current?.insertText('done')).toBe(true)
    await flush()
    expect(textarea().value).toBe('done me')
    expect(textarea().selectionStart).toBe(4)
    expect(store.sendPrompt).not.toHaveBeenCalled()
  })

  it('prompts for missing model download, shows progress on the mic button and never auto-records', async () => {
    const bridge = createFakeBridge(makeVoiceModelStatus({ phase: 'not-downloaded' }))
    bridge.downloadImpl = () => new Promise(() => undefined)
    const voice = voiceHarness({ bridge })
    await renderSession({ voice })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('is needed for local recognition') === true)
    expect(container?.textContent).toContain('4.0 KB')
    expect(container?.textContent).toContain('Local only · audio is never uploaded or saved.')
    expect(button('Download and enable')).toBeDefined()
    expect(button('Cancel')).toBeDefined()

    await act(async () => { button('Cancel')?.click() })
    await flush()
    expect(container?.textContent).not.toContain('is needed for local recognition')

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => button('Download and enable') !== undefined)
    await act(async () => { button('Download and enable')?.click() })
    expect(bridge.downloadCalls).toBe(1)
    await act(async () => {
      bridge.emit(makeVoiceModelStatus({ phase: 'downloading', downloadedBytes: 2048, percent: 50 }))
    })
    await flush()
    expect(container?.textContent).toContain('Downloading model… 50%')
    expect(voiceButton()?.getAttribute('aria-label')).toBe('Downloading model 50%')

    await act(async () => { button('Close')?.click() })
    await flush()
    expect(voiceButton()?.getAttribute('aria-label')).toBe('Downloading model 50%')
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Downloading model… 50%') === true)

    await act(async () => {
      bridge.emit(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    })
    await flush()
    expect(container?.textContent).toContain('Model ready. Tap the microphone to record.')
    expect(voiceButton()?.getAttribute('aria-label')).toBe('Voice input')
    expect(voice.media.requests).toHaveLength(0)
    expect(container?.textContent).not.toContain('Recording…')

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(voice.media.requests).toHaveLength(1)
    await act(async () => { voiceButton()?.click() })
    await flush()
  })

  it('shows download failure in the prompt with retry', async () => {
    const bridge = createFakeBridge(makeVoiceModelStatus({ phase: 'not-downloaded' }))
    bridge.downloadImpl = async () => {
      const failed = makeVoiceModelStatus({ phase: 'error', error: 'HTTP 503' })
      bridge.emit(failed)
      return failed
    }
    const voice = voiceHarness({ bridge })
    await renderSession({ voice })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => button('Download and enable') !== undefined)
    await act(async () => { button('Download and enable')?.click() })
    await flush()
    expect(container?.textContent).toContain('Voice model download failed.')
    expect(button('Retry')).toBeDefined()
    await act(async () => { button('Retry')?.click() })
    await flush()
    expect(bridge.downloadCalls).toBe(2)
  })

  it('shows no-speech and permission errors inline with retry, settings link and preserved draft', async () => {
    const openSettings = vi.fn()
    const voice = voiceHarness({ openSettings })
    voice.audio.decodedPcm = makeSilencePcm(1)
    await renderSession({ voice })
    await act(async () => { setTextareaValue('keep me') })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('No speech was detected.') === true)
    expect(textarea().value).toBe('keep me')
    expect(button('Retry')).toBeDefined()
    expect(button('Change input device in Settings')).toBeDefined()

    await act(async () => { button('Change input device in Settings')?.click() })
    expect(openSettings).toHaveBeenCalledTimes(1)
    expect(container?.textContent).not.toContain('No speech was detected.')

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('No speech was detected.') === true)
    await act(async () => { button('Retry')?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { keydown(textarea(), 'Escape') })

    const denied = voiceHarness()
    denied.media.getUserMediaImpl = async () => {
      const error = new Error('denied')
      error.name = 'NotAllowedError'
      throw error
    }
    await renderSession({ voice: denied })
    await act(async () => { setTextareaValue('draft kept') })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Microphone access was denied.') === true)
    expect(textarea().value).toBe('draft kept')
    expect(button('Retry')).toBeDefined()
    expect(button('Close')).toBeDefined()
  })

  it('retries a failed transcription without losing the draft and inserts on success', async () => {
    const engine = createFakeEngine({
      failNext: new VoiceError('transcribe-failed', 'worker failed'),
      resultText: 'recovered text',
    })
    const voice = voiceHarness({ engine })
    await renderSession({ voice })
    await act(async () => { setTextareaValue('existing ') })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Speech recognition failed.') === true)
    expect(textarea().value).toBe('existing ')
    await act(async () => { button('Retry')?.click() })
    await flush()
    expect(engine.requests).toHaveLength(2)
    expect(textarea().value).toBe('existing recovered text')
    expect(container?.textContent).not.toContain('Speech recognition failed.')
  })

  it('cancels on hidden tab, scope change and unmount, releasing every track', async () => {
    const voice = voiceHarness()
    const store = await renderSession({ voice })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await rerenderSession({ voice, visible: false }, store)
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(container?.textContent).not.toContain('Recording…')

    await rerenderSession({ voice, visible: true }, store)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    const before = voice.media.allTracks.length
    await rerenderSession({ voice, visible: true, sessionId: 'ses_2' }, store)
    expect(voice.media.allTracks.length).toBe(before)
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(container?.textContent).not.toContain('Recording…')

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { root?.unmount() })
    root = null
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(voice.audio.closedContexts).toBeGreaterThan(0)
  })

  it('starts normal recording after a pending model-status check resolves ready', async () => {
    const voice = voiceHarness()
    const startVoiceSpy = vi.spyOn(voice.controller, 'startVoice')
    await renderSession({ voice })
    const gate = deferred<ReturnType<typeof makeVoiceModelStatus> | null>()
    voice.bridge.statusImpl = () => gate.promise
    await act(async () => { voiceButton()?.click() })
    expect(startVoiceSpy).not.toHaveBeenCalled()
    expect(voice.media.requests).toHaveLength(0)
    await act(async () => {
      gate.resolve(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(startVoiceSpy).toHaveBeenCalledTimes(1)
    expect(voice.media.requests).toHaveLength(1)
    expect(voice.media.allTracks.some((track) => !track.stopped)).toBe(true)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('drops a pending model-status check when the tab is hidden and recovers when visible again', async () => {
    const voice = voiceHarness()
    const startVoiceSpy = vi.spyOn(voice.controller, 'startVoice')
    const store = await renderSession({ voice })
    const gate = deferred<ReturnType<typeof makeVoiceModelStatus> | null>()
    voice.bridge.statusImpl = () => gate.promise
    await act(async () => { voiceButton()?.click() })
    await rerenderSession({ voice, visible: false }, store)
    await act(async () => {
      gate.resolve(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    })
    await flush()
    expect(startVoiceSpy).not.toHaveBeenCalled()
    expect(voice.media.requests).toHaveLength(0)
    expect(voice.media.allTracks).toHaveLength(0)
    expect(voice.engine.requests).toHaveLength(0)
    expect(container?.textContent).not.toContain('Recording…')

    voice.bridge.statusImpl = null
    await rerenderSession({ voice, visible: true }, store)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(startVoiceSpy).toHaveBeenCalledTimes(1)
    expect(voice.media.requests).toHaveLength(1)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
  })

  it('drops a pending model-status check after unmount without requesting the microphone', async () => {
    const voice = voiceHarness()
    const startVoiceSpy = vi.spyOn(voice.controller, 'startVoice')
    await renderSession({ voice })
    const gate = deferred<ReturnType<typeof makeVoiceModelStatus> | null>()
    voice.bridge.statusImpl = () => gate.promise
    await act(async () => { voiceButton()?.click() })
    await act(async () => { root?.unmount() })
    root = null
    await act(async () => {
      gate.resolve(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    })
    await flush()
    expect(startVoiceSpy).not.toHaveBeenCalled()
    expect(voice.media.requests).toHaveLength(0)
    expect(voice.media.allTracks).toHaveLength(0)
    expect(voice.engine.requests).toHaveLength(0)
  })

  it('drops a pending model-status check after switching scope or disabling, and on rejection while hidden', async () => {
    const voice = voiceHarness()
    const startVoiceSpy = vi.spyOn(voice.controller, 'startVoice')
    const store = await renderSession({ voice })
    const gate = deferred<ReturnType<typeof makeVoiceModelStatus> | null>()
    voice.bridge.statusImpl = () => gate.promise
    await act(async () => { voiceButton()?.click() })
    await rerenderSession({ voice, sessionId: 'ses_2' }, store)
    await act(async () => {
      gate.resolve(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    })
    await flush()
    expect(startVoiceSpy).not.toHaveBeenCalled()
    expect(voice.media.requests).toHaveLength(0)
    expect(container?.textContent).not.toContain('Recording…')

    // A rejected status check after hiding must not leave a model prompt or a stuck check.
    voice.bridge.statusImpl = null
    await rerenderSession({ voice, sessionId: 'ses_2', visible: true }, store)
    const rejecting = deferred<ReturnType<typeof makeVoiceModelStatus> | null>()
    voice.bridge.statusImpl = () => rejecting.promise
    await act(async () => { voiceButton()?.click() })
    await rerenderSession({ voice, sessionId: 'ses_2', visible: false }, store)
    await act(async () => { rejecting.reject(new Error('status unavailable')) })
    await flush()
    expect(startVoiceSpy).not.toHaveBeenCalled()
    expect(container?.textContent).not.toContain('is needed for local recognition')
    expect(container?.textContent).not.toContain('Recording…')

    // Clearing the pending state on hide lets a restored, still-enabled composer record.
    voice.bridge.statusImpl = null
    await rerenderSession({ voice, sessionId: 'ses_2', visible: true }, store)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(startVoiceSpy).toHaveBeenCalledTimes(1)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
  })

  it('drops a pending model-status check when voice input is disabled in preferences', async () => {
    const voice = voiceHarness()
    const startVoiceSpy = vi.spyOn(voice.controller, 'startVoice')
    await renderSession({ voice })
    const gate = deferred<ReturnType<typeof makeVoiceModelStatus> | null>()
    voice.bridge.statusImpl = () => gate.promise
    await act(async () => { voiceButton()?.click() })
    await act(async () => { updateVoicePreferences({ enabled: false }) })
    await flush()
    expect(voiceButton()).toBeUndefined()
    await act(async () => {
      gate.resolve(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    })
    await flush()
    expect(startVoiceSpy).not.toHaveBeenCalled()
    expect(voice.media.requests).toHaveLength(0)
    expect(voice.media.allTracks).toHaveLength(0)

    voice.bridge.statusImpl = null
    await act(async () => { updateVoicePreferences({ enabled: true }) })
    await flush()
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(startVoiceSpy).toHaveBeenCalledTimes(1)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
  })
})

describe('Room ChatComposer voice entry', () => {
  it('records into the room composer, inserts at the caret and never sends', async () => {
    const engine = createFakeEngine({ resultText: 'room words' })
    const voice = voiceHarness({ engine })
    const ref = createRef<ChatComposerHandle>()
    const { onSubmit } = await renderRoom(voice, { ref })
    expect(voiceButton()).toBeDefined()
    await act(async () => { setTextareaValue('note: ', 6, 6) })
    expect(button('Send')?.disabled).toBe(false)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(button('Send')?.disabled).toBe(true)
    await act(async () => { keydown(textarea(), 'Enter') })
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => textarea().value === 'note: room words')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea().selectionStart).toBe('note: room words'.length)
    expect(button('Send')?.disabled).toBe(false)
    expect(ref.current?.insertText('!')).toBe(true)
    await flush()
    expect(textarea().value).toBe('note: room words!')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('cancels a room recording with Escape and on room change', async () => {
    const voice = voiceHarness()
    await renderRoom(voice)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(container?.textContent).not.toContain('Recording…')

    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    const before = voice.media.allTracks.length
    await act(async () => {
      root?.render(createElement(
        VoiceProvider,
        { controller: voice.controller },
        createElement(ChatComposer, roomProps('grp_2')),
      ))
    })
    await flush()
    expect(voice.media.allTracks.length).toBe(before)
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(container?.textContent).not.toContain('Recording…')
  })

  it('cancels a room recording when the room view is hidden and ignores late results', async () => {
    const engine = createFakeEngine({ manual: true, resultText: 'hidden room words' })
    const voice = voiceHarness({ engine })
    const { onSubmit, rerender } = await renderRoom(voice)
    await act(async () => { setTextareaValue('draft ') })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(voice.media.allTracks.some((track) => !track.stopped)).toBe(true)
    expect(voice.media.requests).toHaveLength(1)

    await rerender({ visible: false })
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(container?.textContent).not.toContain('Recording…')
    expect(voice.engine.requests).toHaveLength(0)

    // Clicking the hidden composer's mic must not start capture.
    await act(async () => { voiceButton()?.click() })
    await flush()
    expect(voice.media.requests).toHaveLength(1)
    expect(voice.media.allTracks).toHaveLength(1)
    expect(voice.engine.requests).toHaveLength(0)
    expect(textarea().value).toBe('draft ')
    expect(onSubmit).not.toHaveBeenCalled()

    // Showing the room again restores normal recording.
    await rerender({ visible: true })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(voice.media.requests).toHaveLength(2)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)

    // Hiding during transcription cancels the result before insertion.
    const transcribeEngine = createFakeEngine({ manual: true, resultText: 'late hidden result' })
    const transcribeVoice = voiceHarness({ engine: transcribeEngine })
    const { onSubmit: onSubmitLate, rerender: rerenderLate } = await renderRoom(transcribeVoice)
    await act(async () => { setTextareaValue('keep ') })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Transcribing…') === true)
    expect(transcribeEngine.pending).toHaveLength(1)
    await rerenderLate({ visible: false })
    await flush()
    expect(transcribeEngine.cancelCalls).toBeGreaterThanOrEqual(1)
    expect(transcribeEngine.pending).toHaveLength(0)
    expect(container?.textContent).not.toContain('Transcribing…')
    expect(container?.textContent).not.toContain('late hidden result')
    expect(textarea().value).toBe('keep ')
    expect(onSubmitLate).not.toHaveBeenCalled()
  })

  it('does not start a room recording while the room view is hidden', async () => {
    const voice = voiceHarness()
    const { onSubmit, rerender } = await renderRoom(voice, { visible: false })
    await act(async () => { setTextareaValue('hidden draft') })
    expect(container?.textContent).not.toContain('Recording…')
    await act(async () => { voiceButton()?.click() })
    await flush()
    expect(voice.media.requests).toHaveLength(0)
    expect(voice.media.allTracks).toHaveLength(0)
    expect(voice.engine.requests).toHaveLength(0)
    expect(container?.textContent).not.toContain('Recording…')
    expect(onSubmit).not.toHaveBeenCalled()

    await rerender({ visible: true })
    await act(async () => { voiceButton()?.click() })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(voice.media.requests).toHaveLength(1)
    expect(button('Send')?.disabled).toBe(true)
    await act(async () => { keydown(textarea(), 'Escape') })
    await flush()
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('hides room voice input without the bridge', async () => {
    await disposeCurrentRender()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(ChatComposer, roomProps()))
    })
    await flush()
    expect(voiceButton()).toBeUndefined()
  })
})

