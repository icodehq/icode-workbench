import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { zipSync, strToU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FileSourceChangedError } from '../client/file-range'
import { OfficePreview } from './OfficePreview'
import type { OfficeLabels } from './types'

vi.mock('./lazy', () => ({
  loadOfficeSurface: async () => ({
    OfficeSurface: (props: { fileName: string }) =>
      createElement('div', { 'data-testid': 'surface' }, `Surface:${props.fileName}`),
  }),
}))

const labels: OfficeLabels = {
  loading: 'Loading document…',
  loadFailed: 'Could not load this document',
  invalidFile: 'This file is invalid or damaged',
  passwordProtected: 'This document is password-protected',
  rangeFailed: 'Could not read this file from the host',
  changedOnDisk: 'This file changed on disk. Reload it.',
  tooComplex: 'This document is too complex to preview',
  retry: 'Retry',
  download: 'Download',
  openExternally: 'Open externally',
  saveCopy: 'Save a copy',
  macroWarningTitle: 'This document may contain macros',
  macroWarningBody: 'Opening it can run macros.',
  cancel: 'Cancel',
  continueAction: 'Continue',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fitWidth: 'Fit width',
  fitPage: 'Fit page',
  find: 'Find',
  findPlaceholder: 'Find in document',
  closeFind: 'Close find',
  previousMatch: 'Previous match',
  nextMatch: 'Next match',
  noMatches: 'No matches',
  matchCount: (current, total) => `${current} of ${total}`,
  previousSlide: 'Previous slide',
  nextSlide: 'Next slide',
  slideOf: (current, total) => `Slide ${current} of ${total}`,
  sheetOf: (current, total) => `Sheet ${current} of ${total}`,
  truncated: 'Preview truncated',
  emptySheet: 'This sheet is empty',
  mergedNote: 'Merged cells are shown unmerged',
}

const COMPOUND = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])

function docxBytes(): Uint8Array {
  return new Uint8Array(zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8('<w:document>hello</w:document>'),
  }))
}

describe('OfficePreview', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function render(
    bytes: Uint8Array | null,
    options: {
      readBytes?: () => Promise<Uint8Array>
      onSourceChanged?: () => void
    } = {},
  ): Promise<void> {
    const readBytes = options.readBytes ?? (async () => bytes ?? new Uint8Array(0))
    await act(async () => {
      root.render(createElement(OfficePreview, {
        kind: 'docx',
        size: bytes?.byteLength ?? 0,
        etag: 'etag-1',
        fileName: 'docs/spec.docx',
        labels,
        readBytes: () => readBytes(),
        onSourceChanged: options.onSourceChanged,
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  async function waitFor(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (condition()) return
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 10))
      })
    }
    throw new Error(`condition not met: ${document.body.textContent}`)
  }

  it('reads bytes once and mounts the family surface', async () => {
    const readBytes = vi.fn(async () => docxBytes())
    await render(null, { readBytes })

    await waitFor(() => document.querySelector('[data-testid="surface"]') !== null)
    expect(document.body.textContent).toContain('Surface:docs/spec.docx')
    expect(readBytes).toHaveBeenCalledTimes(1)
  })

  it('classifies an encrypted compound container as password-protected', async () => {
    await render(COMPOUND)
    await waitFor(() => document.body.textContent?.includes(labels.passwordProtected) === true)
    expect(document.querySelector('[data-testid="surface"]')).toBeNull()
  })

  it('classifies a damaged zip as invalid', async () => {
    await render(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]))
    await waitFor(() => document.body.textContent?.includes(labels.invalidFile) === true)
  })

  it('notifies the host once when the source changed', async () => {
    const onSourceChanged = vi.fn()
    await render(null, {
      readBytes: async () => {
        throw new FileSourceChangedError()
      },
      onSourceChanged,
    })

    await waitFor(() => document.body.textContent?.includes(labels.changedOnDisk) === true)
    expect(onSourceChanged).toHaveBeenCalledTimes(1)
  })

  it('does not notify the host after an unmount', async () => {
    const onSourceChanged = vi.fn()
    await act(async () => {
      root.render(createElement(OfficePreview, {
        kind: 'docx',
        size: 4,
        etag: 'etag-1',
        fileName: 'docs/spec.docx',
        labels,
        readBytes: () => new Promise(() => {}),
        onSourceChanged,
      }))
    })
    await act(async () => root.unmount())
    expect(onSourceChanged).not.toHaveBeenCalled()
    // Recreate the root so afterEach can unmount cleanly.
    root = createRoot(container)
    await act(async () => root.render(createElement('div')))
  })
})
