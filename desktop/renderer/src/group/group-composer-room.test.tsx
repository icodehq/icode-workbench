import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroupMember } from '@shared/client/types/group'
import type { ChatComposerHandle } from '@shared/session/chat/composer/ChatComposer'
import { MAX_CHAT_IMAGE_BYTES } from '@shared/session/chat/composer/image-attachments'
import { BotGroupRoomComposer } from './group-composer-room'

const groupsApi = vi.hoisted(() => ({
  uploadGroupAttachment: vi.fn(),
  deleteGroupAttachment: vi.fn(),
  botGroupImagePreviewPath: vi.fn(),
}))

vi.mock('@shared/client/api/groups', () => groupsApi)

let root: Root | null = null
let container: HTMLDivElement | null = null
let uploadSeq = 0

const members: BotGroupMember[] = [
  member('gmem_nova', 'Nova', { botId: 'bot_nova', avatarShape: 'orb', avatarColor: 'ink' }),
  member('gmem_novabot', 'Nova Bot', { botId: 'bot_novabot', avatarShape: 'orb', avatarColor: 'teal' }),
  member('gmem_verity', 'Verity', { botId: 'bot_verity', avatarShape: 'bloom', avatarColor: 'rose' }),
  member('gmem_patch', 'Patch', { botId: 'bot_patch', avatarShape: 'hex', avatarColor: 'cobalt' }),
  member('gmem_scribe', 'Scribe', {
    botId: 'bot_scribe',
    botHostId: 'hst_remote',
    hostName: 'Studio Mac',
    hostOnline: false,
    presence: 'offline',
  }),
]

function member(id: string, name: string, overrides: Partial<BotGroupMember> = {}): BotGroupMember {
  return {
    id,
    botHostId: 'hst_local',
    botId: `bot_${id}`,
    name,
    role: 'Member',
    avatarShape: 'orb',
    avatarColor: 'ink',
    hostName: 'E2E Desktop',
    hostOnline: true,
    presence: 'idle',
    joinedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

beforeEach(() => {
  for (const fn of Object.values(groupsApi)) fn.mockReset()
  uploadSeq = 0
  groupsApi.botGroupImagePreviewPath.mockImplementation(
    (groupId: string, path: string) =>
      `/v1/groups/${encodeURIComponent(groupId)}/file/preview?path=${encodeURIComponent(path)}`,
  )
  groupsApi.deleteGroupAttachment.mockResolvedValue({ ok: true })
  groupsApi.uploadGroupAttachment.mockImplementation(async (_groupId: string, file: File) => {
    uploadSeq += 1
    const id = `gatt_${uploadSeq}`
    return {
      attachment: {
        attachmentId: id,
        name: file.name || 'image',
        mime: file.type || 'image/png',
        size: file.size,
        path: `.icode/attachments/${id}-${file.name || 'image'}`,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    }
  })
})

async function renderComposer(
  props: Partial<Parameters<typeof BotGroupRoomComposer>[0]> = {},
) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const ref = createRef<ChatComposerHandle>()
  await act(async () => {
    root?.render(createElement(BotGroupRoomComposer, {
      ref,
      groupId: 'grp_1',
      roomName: 'Release room',
      members,
      disabled: false,
      disabledReason: null,
      onSubmit: vi.fn().mockResolvedValue(true),
      ...props,
    }))
  })
  return { host: container, ref }
}

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) })
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string, caret = value.length): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, value)
  textarea.setSelectionRange(caret, caret)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

function keydown(element: Element | null, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  element?.dispatchEvent(event)
  return event
}

function click(element: Element | null): void {
  element?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function options(host: HTMLElement): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('.chat-mention-list [role="option"]'))
}

function optionLabels(host: HTMLElement): string[] {
  return options(host).map((option) => (
    option.querySelector('.chat-picker-name')?.textContent ?? option.textContent ?? ''
  ))
}

function optionByLabel(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return options(host).find((option) => (
    option.querySelector('.chat-picker-name')?.textContent === label
  ))
}

function mentionButton(host: HTMLElement): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('button[data-composer-mention-button]')
  if (button === null) throw new Error('mention button missing')
  return button
}

function pasteFiles(textarea: HTMLTextAreaElement, files: File[]): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files, getData: () => '' } })
  textarea.dispatchEvent(event)
  return event
}

function pngFile(name = 'shot.png', bytes = 4): File {
  return new File([new Uint8Array(bytes)], name, { type: 'image/png' })
}

describe('group room composer', () => {
  it('renders the shared room composer with placeholder, aria labels and no static chip row', async () => {
    const { host } = await renderComposer({
      replies: createElement('button', { type: 'button', 'data-test-replies': '' }, 'Replies: Nova'),
    })
    const textarea = host.querySelector('textarea')!
    expect(textarea.getAttribute('placeholder'))
      .toBe('Message Release room — @ to mention a bot, @everyone for all')
    expect(textarea.getAttribute('aria-label')).toBe('Message Release room')
    expect(host.querySelector('form')?.getAttribute('aria-label')).toBe('Message Release room')
    expect(host.querySelector('.group-mention-hint')).toBeNull()
    expect(host.querySelector('[data-group-mention]')).toBeNull()
    expect(host.querySelector('.group-mention-chip')).toBeNull()
    expect(mentionButton(host).getAttribute('aria-label')).toBe('Mention a member')
    expect(host.querySelector('[data-test-replies]')?.textContent).toBe('Replies: Nova')
    expect(host.textContent).toContain('Bots reply under your post')
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(true)
    expect(host.querySelector('[data-composer-editor]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('filters members from a typed @, highlights the match and wires listbox a11y state', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!

    await act(async () => { setTextareaValue(textarea, '@Ve') })
    expect(optionLabels(host)).toEqual(['@Verity', '@everyone'])
    expect(host.querySelector('.chat-picker-match')?.textContent).toBe('Ve')
    const listbox = host.querySelector('[role="listbox"]')
    expect(listbox).not.toBeNull()
    const editor = host.querySelector('[data-composer-editor]')
    expect(editor?.getAttribute('aria-expanded')).toBe('true')
    expect(editor?.getAttribute('aria-controls')).toBe(listbox?.id)
    expect(editor?.getAttribute('aria-activedescendant')).toBe(options(host)[0]?.id)
    expect(textarea.getAttribute('aria-controls')).toBe(listbox?.id)
    expect(textarea.getAttribute('aria-activedescendant')).toBe(options(host)[0]?.id)
    expect(options(host)[0]?.getAttribute('aria-selected')).toBe('true')

    await act(async () => { keydown(textarea, 'ArrowDown') })
    expect(options(host)[1]?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-composer-editor]')?.getAttribute('aria-activedescendant')).toBe(options(host)[1]?.id)
    expect(textarea.getAttribute('aria-activedescendant')).toBe(options(host)[1]?.id)
    await act(async () => { keydown(textarea, 'ArrowDown') })
    expect(options(host)[0]?.getAttribute('aria-selected')).toBe('true')
    await act(async () => { keydown(textarea, 'ArrowUp') })
    expect(options(host)[1]?.getAttribute('aria-selected')).toBe('true')
    await act(async () => { keydown(textarea, 'ArrowUp') })
    expect(options(host)[0]?.getAttribute('aria-selected')).toBe('true')

    await act(async () => { keydown(textarea, 'Enter') })
    expect(textarea.value).toBe('@Verity ')
    expect(textarea.selectionStart).toBe(8)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    expect(host.querySelector('[data-composer-editor]')?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => { setTextareaValue(textarea, '@Pa') })
    await act(async () => { keydown(textarea, 'Tab') })
    expect(textarea.value).toBe('@Patch ')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('keeps multi-word queries open while a member matches and inserts mid-draft', async () => {
    const { host } = await renderComposer()
    const textarea = host.querySelector('textarea')!

    await act(async () => { setTextareaValue(textarea, '@Nova') })
    expect(optionLabels(host)).toEqual(['@Nova', '@Nova Bot'])
    await act(async () => { setTextareaValue(textarea, '@Nova B') })
    expect(optionLabels(host)).toEqual(['@Nova Bot'])
    await act(async () => { keydown(textarea, 'Enter') })
    expect(textarea.value).toBe('@Nova Bot ')

    await act(async () => { setTextareaValue(textarea, '@Nova @No') })
    expect(optionLabels(host)).toEqual(['@Nova', '@Nova Bot'])
    await act(async () => { click(options(host)[0] ?? null) })
    expect(textarea.value).toBe('@Nova @Nova ')

    await act(async () => { setTextareaValue(textarea, 'hi @Ver there', 7) })
    expect(optionLabels(host)).toEqual(['@Verity', '@everyone'])
    await act(async () => { keydown(textarea, 'Enter') })
    expect(textarea.value).toBe('hi @Verity  there')
    expect(textarea.selectionStart).toBe(11)
  })

  it('supports mouse selection, hover highlight, offline notes and @everyone last', async () => {
    const { host } = await renderComposer()
    const textarea = host.querySelector('textarea')!

    await act(async () => { setTextareaValue(textarea, '@') })
    expect(optionLabels(host)).toEqual([
      '@Nova', '@Nova Bot', '@Verity', '@Patch', '@Scribe', '@everyone',
    ])
    const verity = optionByLabel(host, '@Verity')!
    await act(async () => {
      verity.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(verity.getAttribute('aria-selected')).toBe('true')
    await act(async () => { click(verity) })
    expect(textarea.value).toBe('@Verity ')

    await act(async () => { setTextareaValue(textarea, '@Sc') })
    const scribe = optionByLabel(host, '@Scribe')!
    expect(scribe.textContent).toContain('Studio Mac · offline')
    expect(scribe.getAttribute('data-offline')).toBe('')
    expect(scribe.getAttribute('aria-disabled')).toBeNull()
    await act(async () => { click(scribe) })
    expect(textarea.value).toBe('@Scribe ')

    await act(async () => { setTextareaValue(textarea, '@every') })
    expect(optionLabels(host)).toEqual(['@everyone'])
    await act(async () => { keydown(textarea, 'Enter') })
    expect(textarea.value).toBe('@everyone ')
  })

  it('dismisses with Escape until the token changes, and shows No matching member without sending', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!

    await act(async () => { setTextareaValue(textarea, '@Ve') })
    expect(host.querySelector('.chat-mention-inline')).not.toBeNull()
    await act(async () => { keydown(textarea, 'Escape') })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    await act(async () => { setTextareaValue(textarea, '@Ver') })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    // A new token at a different position opens again.
    await act(async () => { setTextareaValue(textarea, 'hi @Pa') })
    expect(host.querySelector('.chat-mention-inline')).not.toBeNull()
    await act(async () => { keydown(textarea, 'Escape') })
    await act(async () => { setTextareaValue(textarea, '') })
    await act(async () => { setTextareaValue(textarea, '@Ve') })
    expect(host.querySelector('.chat-mention-inline')).not.toBeNull()

    await act(async () => { setTextareaValue(textarea, '@zz') })
    expect(host.querySelector('.chat-mention-empty')?.textContent).toBe('No matching member')
    const enter = await act(async () => keydown(textarea, 'Enter'))
    expect(enter.defaultPrevented).toBe(true)
    await flush()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea.value).toBe('@zz')
    await act(async () => { keydown(textarea, 'Escape') })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    await act(async () => { keydown(textarea, 'Enter') })
    await flush()
    expect(onSubmit).toHaveBeenCalledWith('@zz', [])
  })

  it('ignores @ and keys while IME composition is active, then applies normal rules after commit', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!

    await act(async () => {
      textarea.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    })
    await act(async () => { setTextareaValue(textarea, '@Ve') })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    await act(async () => { keydown(textarea, 'Enter') })
    await flush()
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => {
      textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    })
    expect(host.querySelector('.chat-mention-inline')).not.toBeNull()
    expect(optionLabels(host)[0]).toBe('@Verity')
  })

  it('opens the unfiltered menu from the @ button, inserts at the caret and closes on Esc/click-away', async () => {
    const { host } = await renderComposer()
    const textarea = host.querySelector('textarea')!

    await act(async () => { setTextareaValue(textarea, 'hello') })
    await act(async () => { click(mentionButton(host)) })
    expect(optionLabels(host)).toEqual([
      '@Nova', '@Nova Bot', '@Verity', '@Patch', '@Scribe', '@everyone',
    ])
    expect(mentionButton(host).getAttribute('aria-expanded')).toBe('true')
    await act(async () => { click(optionByLabel(host, '@Nova') ?? null) })
    expect(textarea.value).toBe('hello @Nova ')
    expect(textarea.selectionStart).toBe(12)

    await act(async () => { click(mentionButton(host)) })
    expect(host.querySelector('.chat-mention-inline')).not.toBeNull()
    await act(async () => { keydown(textarea, 'Escape') })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    expect(textarea.value).toBe('hello @Nova ')

    await act(async () => { setTextareaValue(textarea, 'keep me') })
    await act(async () => { click(mentionButton(host)) })
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    expect(textarea.value).toBe('keep me')

    await act(async () => { click(mentionButton(host)) })
    await act(async () => { click(mentionButton(host)) })
    expect(host.querySelector('.chat-mention-inline')).toBeNull()
    expect(textarea.value).toBe('keep me')
  })

  it('inserts mentions from the imperative handle and focuses the editor', async () => {
    const { host, ref } = await renderComposer()
    const textarea = host.querySelector('textarea')!
    await act(async () => { ref.current?.insertMention?.('Nova Bot') })
    await flush()
    expect(textarea.value).toBe('@Nova Bot ')
    expect(document.activeElement).toBe(textarea)
    await act(async () => { setTextareaValue(textarea, 'hello') })
    await act(async () => { ref.current?.insertMention?.('Patch') })
    await flush()
    expect(textarea.value).toBe('hello @Patch ')
    expect(document.activeElement).toBe(textarea)
  })

  it('submits on Enter, keeps Shift+Enter for a newline and restores the draft on failure', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    await act(async () => { setTextareaValue(textarea, 'Hello team') })
    const shifted = await act(async () => keydown(textarea, 'Enter', { shiftKey: true }))
    expect(shifted.defaultPrevented).toBe(false)
    await act(async () => { keydown(textarea, 'Enter') })
    await flush()
    expect(onSubmit).toHaveBeenCalledWith('Hello team', [])
    expect(textarea.value).toBe('Hello team')

    onSubmit.mockResolvedValueOnce(true)
    await act(async () => { keydown(textarea, 'Enter') })
    await flush()
    expect(textarea.value).toBe('')
  })

  it('disables sending and mentions when the room is offline', async () => {
    const { host } = await renderComposer({
      disabled: true,
      disabledReason: 'The room host is offline.',
    })
    const textarea = host.querySelector('textarea')!
    expect(textarea.disabled).toBe(true)
    expect(textarea.title).toBe('The room host is offline.')
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(true)
    expect(mentionButton(host).disabled).toBe(true)
  })

  it('pastes images, previews and removes them, then sends with text or alone', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    const sendButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')

    await act(async () => { pasteFiles(textarea, [pngFile('shot.png')]) })
    await flush()
    expect(groupsApi.uploadGroupAttachment).toHaveBeenCalledTimes(1)
    expect(groupsApi.uploadGroupAttachment.mock.calls[0]?.[0]).toBe('grp_1')
    expect(groupsApi.uploadGroupAttachment.mock.calls[0]?.[1]).toBeInstanceOf(File)
    const image = host.querySelector<HTMLImageElement>('.chat-attachment-image img[alt="shot.png"]')
    expect(image).not.toBeNull()
    expect(image?.getAttribute('src') ?? '').toMatch(/^(blob:|.*\/v1\/groups\/grp_1\/file\/preview\?path=)/)
    expect(sendButton()?.disabled).toBe(false)

    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove image"]')
    expect(remove).not.toBeNull()
    await act(async () => { remove?.click() })
    await flush()
    expect(groupsApi.deleteGroupAttachment).toHaveBeenCalledWith('grp_1', 'gatt_1')
    expect(host.querySelector('.chat-attachment-image img[alt="shot.png"]')).toBeNull()
    expect(sendButton()?.disabled).toBe(true)

    await act(async () => { pasteFiles(textarea, [pngFile('with-text.png')]) })
    await flush()
    await act(async () => { setTextareaValue(textarea, 'Look at this') })
    await act(async () => { sendButton()?.click() })
    await flush()
    expect(onSubmit).toHaveBeenLastCalledWith('Look at this', ['gatt_2'])
    expect(textarea.value).toBe('')
    expect(host.querySelector('.chat-attachment-image')).toBeNull()

    await act(async () => { pasteFiles(textarea, [pngFile('only.png')]) })
    await flush()
    await act(async () => { sendButton()?.click() })
    await flush()
    expect(onSubmit).toHaveBeenLastCalledWith('', ['gatt_3'])
    expect(host.querySelector('.chat-attachment-image')).toBeNull()
  })

  it('keeps draft and attachments when sending fails', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    await act(async () => { pasteFiles(textarea, [pngFile('keep.png')]) })
    await flush()
    await act(async () => { setTextareaValue(textarea, 'Keep me') })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click() })
    await flush()
    expect(onSubmit).toHaveBeenCalledWith('Keep me', ['gatt_1'])
    expect(textarea.value).toBe('Keep me')
    expect(host.querySelector('.chat-attachment-image img[alt="keep.png"]')).not.toBeNull()
  })

  it('rejects unsupported, oversized and too many files with inline errors', async () => {
    const { host } = await renderComposer()
    const textarea = host.querySelector('textarea')!

    await act(async () => {
      pasteFiles(textarea, [new File(['hello'], 'notes.txt', { type: 'text/plain' })])
    })
    await flush()
    expect(host.textContent).toContain('Only PNG, JPEG, WebP, or GIF images can be attached.')
    expect(groupsApi.uploadGroupAttachment).not.toHaveBeenCalled()
    expect(host.querySelector('.chat-attachment-image')).toBeNull()
    expect(textarea.value).toBe('')

    await act(async () => {
      pasteFiles(textarea, [new File([new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1)], 'big.png', { type: 'image/png' })])
    })
    await flush()
    expect(host.textContent).toContain('Each image must be 3 MB or smaller.')
    expect(groupsApi.uploadGroupAttachment).not.toHaveBeenCalled()

    await act(async () => {
      pasteFiles(textarea, Array.from({ length: 9 }, (_, index) => pngFile(`img-${index}.png`)))
    })
    await flush()
    expect(host.textContent).toContain('You can attach up to 8 images.')
    expect(groupsApi.uploadGroupAttachment).not.toHaveBeenCalled()
  })

  it('leaves plain text paste untouched and disables send while uploading', async () => {
    let resolveUpload: (value: unknown) => void = () => {}
    groupsApi.uploadGroupAttachment.mockImplementation(() => new Promise((resolve) => {
      resolveUpload = resolve
    }))
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    const sendButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')

    const plain = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(plain, 'clipboardData', { value: { files: [], getData: () => 'pasted text' } })
    textarea.dispatchEvent(plain)
    expect(plain.defaultPrevented).toBe(false)
    expect(groupsApi.uploadGroupAttachment).not.toHaveBeenCalled()

    await act(async () => { setTextareaValue(textarea, 'Wait for image') })
    await act(async () => { pasteFiles(textarea, [pngFile('slow.png')]) })
    expect(host.querySelector('.chat-attachment-image')).not.toBeNull()
    expect(sendButton()?.disabled).toBe(true)
    await act(async () => {
      resolveUpload({
        attachment: {
          attachmentId: 'gatt_slow',
          name: 'slow.png',
          mime: 'image/png',
          size: 4,
          path: '.icode/attachments/gatt_slow-slow.png',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })
    await flush()
    expect(sendButton()?.disabled).toBe(false)
    expect(host.querySelector('.chat-attachment-image img[alt="slow.png"]')).not.toBeNull()
  })

  it('shows live audience, single-recipient context ring and meta, reply prefill, quote and draft scope', async () => {
    const onEscape = vi.fn()
    const harness = {
      id: 'claude', label: 'Claude Code', group: 'primary', status: 'available',
      capabilities: { hook: true, program: true, title: true, plugin: true, chat: true, chatSteer: true },
    }
    const seats = new Map([['gmem_nova', {
      memberId: 'gmem_nova',
      state: null,
      viewModel: { context: { usage: { usedTokens: 24000, windowTokens: 200000, percent: 12 } } },
      session: {
        id: 'ses_nova', worktreeId: '', title: 'Nova', harness: 'claude', providerId: '',
        permissionMode: 'ask' as const, state: 'live' as const, exitCode: null, exitRequested: false,
        error: null, resumeAvailable: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      },
      harness,
    }]])
    const draftScopeKey = 'room-draft-test-key'
    localStorage.removeItem(`icode.chat.draft.room.${draftScopeKey}`)
    const { host, ref } = await renderComposer({
      replyMode: { kind: 'mentions' },
      seats: seats as never,
      draftScopeKey,
      onEscape,
    })
    const textarea = host.querySelector('textarea')!
    await act(async () => { setTextareaValue(textarea, '@No') })
    await act(async () => { click(optionByLabel(host, '@Nova') ?? null) })
    expect(host.querySelector('[data-group-audience]')?.textContent).toContain('Sends to Nova')
    expect(host.querySelector('[data-group-audience]')?.getAttribute('data-group-audience')).toBe('member')
    expect(host.querySelector('[data-chat-context-usage]')?.getAttribute('title'))
      .toBe('Context 12% used · 24k / 200k tokens')
    expect(host.querySelector('.group-recipient-meta')?.textContent).toContain('Claude Code')
    expect(host.querySelector('.group-recipient-meta')?.textContent).toContain('Ask every time')

    await act(async () => { setTextareaValue(textarea, 'hello @No') })
    await act(async () => { keydown(textarea, 'Escape') })
    await flush()
    // Picker opens again on a new token; the second Escape reaches the Stop handler.
    await act(async () => { keydown(textarea, 'Escape') })
    await flush()
    expect(onEscape).toHaveBeenCalled()

    await act(async () => { ref.current?.replyTo?.('Nova') })
    expect(textarea.value).toBe('@Nova hello @No')
    await act(async () => { ref.current?.appendQuote?.('quoted line') })
    expect(textarea.value).toBe('@Nova hello @No\n\n> quoted line\n\n')
    expect(localStorage.getItem(`icode.chat.draft.room.${draftScopeKey}`)).toContain('quoted line')

    // Quoting a turn replaces a bare @Mention draft, addresses the quoted
    // member and appends the quote in one tick.
    await act(async () => { setTextareaValue(textarea, '@Scout') })
    await act(async () => {
      ref.current?.replyTo?.('Nova')
      ref.current?.appendQuote?.('same tick')
    })
    expect(textarea.value).toBe('@Nova\n\n> same tick\n\n')

    await act(async () => { setTextareaValue(textarea, '/compact') })
    expect(host.querySelector('[data-group-audience]')?.getAttribute('data-group-audience')).toBe('mentions-only')
    expect(host.querySelector('[data-group-audience]')?.textContent).toContain('No bot asked')
  })

})
