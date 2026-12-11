import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  canOpenExternally,
  desktopFileActionsAvailable,
  fileNameOf,
  openFileExternally,
  saveFileCopy,
  triggerFileDownload,
} from './file-actions'

function installBridge(files: {
  openExternal?: (request: unknown) => Promise<{ ok: boolean; reason?: string }>
  saveCopy?: (request: unknown) => Promise<{ ok: boolean; reason?: string }>
}): void {
  ;(window as unknown as { icodeShell?: { files?: unknown } }).icodeShell = { files }
}

describe('file actions', () => {
  afterEach(() => {
    delete (window as unknown as { icodeShell?: unknown }).icodeShell
    vi.restoreAllMocks()
  })

  it('opens only allowlisted document, media, archive, and font types externally', () => {
    expect(canOpenExternally('docs/report.docx')).toBe(true)
    expect(canOpenExternally('slides/deck.PPTX')).toBe(true)
    expect(canOpenExternally('legacy.xls')).toBe(true)
    expect(canOpenExternally('notes.md')).toBe(true)
    expect(canOpenExternally('setup.exe')).toBe(false)
    expect(canOpenExternally('script.sh')).toBe(false)
    expect(canOpenExternally('Makefile')).toBe(false)
    expect(canOpenExternally('archive.tar.gz')).toBe(true)
  })

  it('derives a safe download name from either path style', () => {
    expect(fileNameOf('docs/report.docx')).toBe('report.docx')
    expect(fileNameOf('C:\\Users\\me\\deck.pptx')).toBe('deck.pptx')
    expect(fileNameOf('')).toBe('download')
  })

  it('detects the desktop bridge', () => {
    expect(desktopFileActionsAvailable()).toBe(false)
    installBridge({})
    expect(desktopFileActionsAvailable()).toBe(true)
  })

  it('downloads through an anchor in the browser', () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    triggerFileDownload({ hostId: 'hst_1', worktreeId: 'wt_1', path: 'docs/report.docx' })

    expect(click).toHaveBeenCalledTimes(1)
    const anchor = click.mock.instances[0] as HTMLAnchorElement
    expect(anchor.download).toBe('report.docx')
    expect(anchor.getAttribute('href')).toContain('/v1/hosts/hst_1/worktrees/wt_1/file/download')
  })

  it('uses the desktop bridge for open and save', async () => {
    const openExternal = vi.fn(async () => ({ ok: true }))
    const saveCopy = vi.fn(async () => ({ ok: true }))
    installBridge({ openExternal, saveCopy })
    const request = { hostId: 'hst_1', worktreeId: 'wt_1', path: 'docs/report.docx' }

    await expect(openFileExternally(request)).resolves.toEqual({ ok: true })
    await expect(saveFileCopy(request)).resolves.toEqual({ ok: true })
    expect(openExternal).toHaveBeenCalledWith(request)
    expect(saveCopy).toHaveBeenCalledWith(request)
  })

  it('falls back to a download when the bridge is unavailable at runtime', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    installBridge({ openExternal: async () => ({ ok: false, reason: 'download_failed' }) })
    const request = { hostId: 'hst_1', worktreeId: 'wt_1', path: 'docs/report.docx' }

    await expect(openFileExternally(request)).resolves.toEqual({ ok: true })
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('does not download when the user cancels the save dialog', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    installBridge({ saveCopy: async () => ({ ok: false, reason: 'cancelled' }) })
    const request = { hostId: 'hst_1', worktreeId: 'wt_1', path: 'docs/report.docx' }

    await expect(saveFileCopy(request)).resolves.toEqual({ ok: false, reason: 'cancelled' })
    expect(click).not.toHaveBeenCalled()
  })
})
