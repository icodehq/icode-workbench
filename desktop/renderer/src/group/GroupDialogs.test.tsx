import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import { describeGroupError } from './form'
import { DeleteGroupDialog, type GroupNameTarget } from './GroupDialogs'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  document.body.innerHTML = ''
})

const t = (key: string, vars?: Record<string, string | number>): string => {
  if (vars === undefined) return key
  return key.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]))
}

const target: GroupNameTarget = {
  id: 'grp_1',
  name: 'ErrProof 7Q2Z',
  hostName: 'Windows PC',
  folder: 'group-errproof-7q2z',
}

async function renderDialog(error: string | null, onConfirm: () => void = vi.fn()) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(DeleteGroupDialog, {
      target,
      busy: false,
      error,
      onClose: vi.fn(),
      onConfirm,
    }))
  })
}

function dialogButton(name: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === name)
}

describe('DeleteGroupDialog', () => {
  it('shows the specific host reason and request id instead of a generic failure', async () => {
    const error = describeGroupError(
      new ApiError(
        409,
        'path_busy',
        'group workspace folder could not be removed: the folder or a file in it is in use (group-room/sub/file.txt)',
        'req_7q2z',
      ),
      'The group could not be deleted.',
      t,
    )
    await renderDialog(error)
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(
      'group workspace folder could not be removed: the folder or a file in it is in use (group-room/sub/file.txt)',
    )
    expect(alert?.textContent).toContain('request ID: req_7q2z')
    expect(alert?.textContent).not.toContain('host operation failed')
    expect(document.body.textContent).toContain(
      'The room and its messages are still intact. Fix the problem and retry.',
    )
  })

  it('turns the confirm button into Retry and keeps the dialog open after a failure', async () => {
    const onConfirm = vi.fn()
    await renderDialog('permission denied (request ID: req_retry)', onConfirm)
    expect(dialogButton('Delete group')).toBeUndefined()
    const retry = dialogButton('Retry')
    expect(retry).not.toBeUndefined()
    await act(async () => { retry?.click() })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('permission denied')
  })

  it('renders without an error alert when no failure is shown', async () => {
    await renderDialog(null)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(dialogButton('Delete group')).not.toBeUndefined()
    expect(dialogButton('Retry')).toBeUndefined()
    expect(document.body.textContent).toContain('This cannot be undone.')
  })
})
