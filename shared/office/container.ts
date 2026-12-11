import { isCompoundOfficeKind, type OfficeKind } from '../client/office-kinds'

export type OfficeContainer = 'zip' | 'compound' | 'unknown'

export interface OfficeContainerInfo {
  container: OfficeContainer
  /** An OOXML extension stored in a compound file is password-protected. */
  passwordProtected: boolean
  valid: boolean
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] // PK local file header
const COMPOUND_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.byteLength < magic.length) return false
  for (let index = 0; index < magic.length; index += 1) {
    if (bytes[index] !== magic[index]) return false
  }
  return true
}

/**
 * Sniff the package container before handing bytes to a renderer. OOXML
 * packages are ZIPs; `.xls` is a compound file. OOXML behind a compound file
 * is the encrypted form Office writes.
 */
export function sniffOfficeContainer(bytes: Uint8Array, kind: OfficeKind): OfficeContainerInfo {
  if (startsWith(bytes, ZIP_MAGIC)) {
    return {
      container: 'zip',
      passwordProtected: false,
      valid: !isCompoundOfficeKind(kind),
    }
  }
  if (startsWith(bytes, COMPOUND_MAGIC)) {
    if (isCompoundOfficeKind(kind)) {
      return { container: 'compound', passwordProtected: false, valid: true }
    }
    return { container: 'compound', passwordProtected: true, valid: false }
  }
  return { container: 'unknown', passwordProtected: false, valid: false }
}
