/**
 * PDF range limits shared by the desktop client and previews.
 *
 * The API gates `file.range` to PDF and Office paths and caps one decoded
 * range at `MAX_FILE_RANGE_BYTES`. Keep these values in sync with
 * server/internal/api/httpapi.go and server/internal/protocol/files.go.
 */

export { MAX_FILE_RANGE_BYTES } from './file-range'

/** Bytes requested per range call; small enough to keep the first page quick. */
export const PDF_RANGE_CHUNK_BYTES = 1024 * 1024

/** True for `.pdf` paths (case-insensitive), matching the API allowlist. */
export function isPdfPath(path: string): boolean {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return false
  return base.slice(dot + 1).toLowerCase() === 'pdf'
}
