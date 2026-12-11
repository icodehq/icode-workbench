import { zipSync, strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'

import { DOCX_ZIP_LIMITS, OfficeZipError, inspectOfficeZip } from './zip-guard'

const CENTRAL = 0x02014b50

function fixture(): Uint8Array {
  return new Uint8Array(zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8('<w:document>hello</w:document>'),
  }))
}

function centralOffset(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let at = 0; at + 4 <= bytes.byteLength; at += 1) {
    if (view.getUint32(at, true) === CENTRAL) return at
  }
  throw new Error('central directory not found')
}

function patched(bytes: Uint8Array, patch: (view: DataView, central: number) => void): Uint8Array {
  const copy = bytes.slice()
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  patch(view, centralOffset(copy))
  return copy
}

describe('inspectOfficeZip', () => {
  it('accepts a valid ZIP and verifies inflated sizes', async () => {
    await expect(inspectOfficeZip(fixture(), DOCX_ZIP_LIMITS)).resolves.toBeUndefined()
    await expect(
      inspectOfficeZip(fixture(), DOCX_ZIP_LIMITS, { verifyInflated: true }),
    ).resolves.toBeUndefined()
  })

  it('rejects bytes without a ZIP central directory', async () => {
    await expect(
      inspectOfficeZip(Uint8Array.of(1, 2, 3), DOCX_ZIP_LIMITS),
    ).rejects.toMatchObject({ reason: 'unsupported' })
    await expect(
      inspectOfficeZip(new Uint8Array(0), DOCX_ZIP_LIMITS),
    ).rejects.toBeInstanceOf(OfficeZipError)
  })

  it('rejects an empty archive', async () => {
    await expect(
      inspectOfficeZip(new Uint8Array(zipSync({})), DOCX_ZIP_LIMITS),
    ).rejects.toMatchObject({ reason: 'unsupported' })
  })

  it('enforces the entry budget', async () => {
    await expect(
      inspectOfficeZip(fixture(), { ...DOCX_ZIP_LIMITS, maxEntries: 1 }),
    ).rejects.toMatchObject({ reason: 'too-large' })
  })

  it('enforces per-entry and total declared-size budgets', async () => {
    await expect(
      inspectOfficeZip(fixture(), { ...DOCX_ZIP_LIMITS, maxEntryBytes: 4 }),
    ).rejects.toMatchObject({ reason: 'too-large' })
    await expect(
      inspectOfficeZip(fixture(), { ...DOCX_ZIP_LIMITS, maxTotalBytes: 8 }),
    ).rejects.toMatchObject({ reason: 'too-large' })
  })

  it('detects declared sizes that hide the real payload', async () => {
    const lying = patched(fixture(), (view, central) => {
      view.setUint32(central + 24, 1, true)
    })
    await expect(
      inspectOfficeZip(lying, DOCX_ZIP_LIMITS, { verifyInflated: true }),
    ).rejects.toMatchObject({ reason: 'unsupported' })
  })

  it('rejects encrypted archives', async () => {
    const encrypted = patched(fixture(), (view, central) => {
      view.setUint16(central + 8, view.getUint16(central + 8, true) | 1, true)
    })
    await expect(
      inspectOfficeZip(encrypted, DOCX_ZIP_LIMITS),
    ).rejects.toMatchObject({ reason: 'encrypted' })
  })

  it('stops when the document was superseded', async () => {
    await expect(
      inspectOfficeZip(fixture(), DOCX_ZIP_LIMITS, {
        verifyInflated: true,
        cancelled: () => true,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
