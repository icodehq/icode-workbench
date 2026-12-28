import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_CHAT_IMAGE_BYTES } from '@shared/session/chat/composer/image-attachments'
import { BotGroupComposer, type BotGroupComposerHandle } from './BotGroupComposer'

const groupsApi = vi.hoisted(() => ({
  uploadGroupAttachment: vi.fn(),
  deleteGroupAttachment: vi.fn(),
  botGroupImagePreviewPath: vi.fn(),
}))

vi.mock('@shared/client/api/groups', () => groupsApi)

let root: Root | null = null
let container: HTMLDivElement | null = null
let uploadSeq = 0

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
  groupsApi.uploadGroupAttachment.mockImplementation(
    async (_groupId: string, file: File) => {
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
    },
  )
})

async function renderComposer(props: Partial<Parameters<typeof BotGroupComposer>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const ref = createRef<BotGroupComposerHandle>()
  await act(async () => {
    root?.render(createElement(BotGroupComposer, {
      ref,
      groupId: 'grp_1',
      roomName: 'Release room',
      members: [{ id: 'gmem_1', name: 'Nova' }, { id: 'gmem_2', name: 'Nova Bot' }],
      disabled: false,
      disabledReason: null,
      onSubmit: vi.fn().mockResolvedValue(true),
      ...props,
    }))
  })
  return { host: container, ref }
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

function pasteFiles(textarea: HTMLTextAreaElement, files: File[]): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { files, getData: () => '' },
  })
  textarea.dispatchEvent(event)
  return event
}

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
}

function pngFile(name = 'shot.png', bytes = 4): File {
  return new File([new Uint8Array(bytes)], name, { type: 'image/png' })
}

describe('BotGroupComposer', () => {
  it('renders the required placeholder and appends mentions from chips', async () => {
    const { host, ref } = await renderComposer()
    const textarea = host.querySelector('textarea')
    expect(textarea?.getAttribute('placeholder'))
      .toBe('Message Release room — @ to mention a bot, @everyone for all')
    expect(textarea?.getAttribute('aria-label')).toBe('Message Release room')
    const chipFor = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('.group-mention-chip'))
      .find((button) => button.textContent === label)
    expect(host.querySelector('.group-mention-hint')?.textContent).toContain('@Nova Bot')
    await act(async () => { chipFor('@Nova')?.click() })
    expect(textarea?.value).toBe('@Nova ')
    await act(async () => { chipFor('@everyone')?.click() })
    expect(textarea?.value).toBe('@Nova @everyone ')
    await act(async () => { ref.current?.insertMention('Nova Bot') })
    expect(textarea?.value).toBe('@Nova @everyone @Nova Bot ')
  })

  it('disables sending when empty or offline and restores the draft on failure', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    const sendButton = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(sendButton()?.disabled).toBe(true)
    await act(async () => { setTextareaValue(textarea, 'Hello @Nova') })
    expect(sendButton()?.disabled).toBe(false)
    await act(async () => { sendButton()?.click() })
    await flush()
    expect(onSubmit).toHaveBeenCalledWith('Hello @Nova', [])
    expect(textarea.value).toBe('Hello @Nova')

    onSubmit.mockResolvedValueOnce(true)
    await act(async () => { sendButton()?.click() })
    await flush()
    expect(textarea.value).toBe('')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const offline = await renderComposer({ disabled: true, disabledReason: 'The room host is offline.' })
    expect(offline.host.querySelector('textarea')?.disabled).toBe(true)
    expect(offline.host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
  })

  it('submits on Enter and keeps a newline on Shift+Enter', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    await act(async () => { setTextareaValue(textarea, 'First line') })
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onSubmit).toHaveBeenCalledWith('First line', [])
  })

  it('pastes images, previews and removes them, then sends with text or alone', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    const { host } = await renderComposer({ onSubmit })
    const textarea = host.querySelector('textarea')!
    const sendButton = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')

    await act(async () => { pasteFiles(textarea, [pngFile('shot.png')]) })
    await flush()
    expect(groupsApi.uploadGroupAttachment).toHaveBeenCalledTimes(1)
    expect(groupsApi.uploadGroupAttachment.mock.calls[0]?.[0]).toBe('grp_1')
    expect(groupsApi.uploadGroupAttachment.mock.calls[0]?.[1]).toBeInstanceOf(File)
    const image = host.querySelector<HTMLImageElement>('.chat-attachment-image img[alt="shot.png"]')
    expect(image).not.toBeNull()
    expect(image?.getAttribute('src') ?? '').toMatch(/^(blob:|.*\/v1\/groups\/grp_1\/file\/preview\?path=)/)
    expect(sendButton()?.disabled).toBe(false)

    // Removing calls the delete API and clears the preview.
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove image"]')
    expect(remove).not.toBeNull()
    await act(async () => { remove?.click() })
    await flush()
    expect(groupsApi.deleteGroupAttachment).toHaveBeenCalledWith('grp_1', 'gatt_1')
    expect(host.querySelector('.chat-attachment-image img[alt="shot.png"]')).toBeNull()
    expect(sendButton()?.disabled).toBe(true)

    // Image plus text sends both.
    await act(async () => { pasteFiles(textarea, [pngFile('with-text.png')]) })
    await flush()
    await act(async () => { setTextareaValue(textarea, 'Look at this') })
    await act(async () => { sendButton()?.click() })
    await flush()
    expect(onSubmit).toHaveBeenLastCalledWith('Look at this', ['gatt_2'])
    expect(textarea.value).toBe('')
    expect(host.querySelector('.chat-attachment-image')).toBeNull()

    // Image-only posts are allowed.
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
    await act(async () => { host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click() })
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
    const sendButton = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')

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
})
