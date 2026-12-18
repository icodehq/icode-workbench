/**
 * Office preview kinds shared by the desktop client and previews.
 *
 * The API range allowlist in server/internal/api/httpapi.go mirrors these
 * extensions. Legacy .doc/.ppt are intentionally absent; they open externally.
 */

export type OfficeKind =
  | 'docx'
  | 'xlsx'
  | 'xlsm'
  | 'xlsb'
  | 'xls'
  | 'ods'
  | 'pptx'
  | 'pptm'
  | 'ppsx'
  | 'ppsm'
  | 'potx'
  | 'potm'

export type OfficeFamily = 'docx' | 'xlsx' | 'pptx'

/** Whole-file assembly and parser memory stay bounded by this cap. */
export const OFFICE_PREVIEW_MAX_BYTES = 64 * 1024 * 1024

const KIND_BY_EXTENSION: Record<string, OfficeKind> = {
  docx: 'docx',
  xlsx: 'xlsx',
  xlsm: 'xlsm',
  xlsb: 'xlsb',
  xls: 'xls',
  ods: 'ods',
  pptx: 'pptx',
  pptm: 'pptm',
  ppsx: 'ppsx',
  ppsm: 'ppsm',
  potx: 'potx',
  potm: 'potm',
}

const MACRO_EXTENSIONS = new Set([
  'docm',
  'dotm',
  'xlsm',
  'xltm',
  'xlam',
  'xlsb',
  'pptm',
  'ppsm',
  'potm',
  'ppam',
])

function basename(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(slash + 1)
}

function extensionOf(path: string): string | null {
  const base = basename(path)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return null
  return base.slice(dot + 1).toLowerCase()
}

/** Classify an Office path by its basename extension. */
export function officeKindForPath(path: string): OfficeKind | null {
  const extension = extensionOf(path)
  return extension === null ? null : KIND_BY_EXTENSION[extension] ?? null
}

export function officeFamilyForKind(kind: OfficeKind): OfficeFamily {
  if (kind === 'docx') return 'docx'
  if (kind === 'pptx' || kind === 'pptm' || kind === 'ppsx' || kind === 'ppsm' ||
    kind === 'potx' || kind === 'potm') {
    return 'pptx'
  }
  return 'xlsx'
}

export function isOfficePath(path: string): boolean {
  return officeKindForPath(path) !== null
}

/** True for formats that can carry macros; external open needs a warning. */
export function isMacroOfficePath(path: string): boolean {
  const extension = extensionOf(path)
  return extension !== null && MACRO_EXTENSIONS.has(extension)
}

/** ZIP-container OOXML kinds; .xls uses the compound-file container. */
export function isOfficeZipKind(kind: OfficeKind): boolean {
  return kind !== 'xls'
}

/** The legacy compound-file spreadsheet container. */
export function isCompoundOfficeKind(kind: OfficeKind): boolean {
  return kind === 'xls'
}
