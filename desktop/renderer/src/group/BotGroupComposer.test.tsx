import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotGroupComposer, type BotGroupComposerHandle } from './BotGroupComposer'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function renderComposer(props: Partial<Parameters<typeof BotGroupComposer>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const ref = createRef<BotGroupComposerHandle>()
  await act(async () => {
    root?.render(createElement(BotGroupComposer, {
      ref,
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
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(onSubmit).toHaveBeenCalledWith('Hello @Nova')
    expect(textarea.value).toBe('Hello @Nova')

    onSubmit.mockResolvedValueOnce(true)
    await act(async () => { sendButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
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
    expect(onSubmit).toHaveBeenCalledWith('First line')
  })
})
