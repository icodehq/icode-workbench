/**
 * PDF range limits shared by the desktop and web clients.
 *
 * The API gates `file.range` to PDF paths and caps one decoded range at
 * `MaxFileRangeBytes`. Keep these values in sync with
 * server/internal/api/httpapi.go and server/internal/protocol/files.go.
 */

/** Largest decoded range the API/host will return (4 MiB). */
export const MAX_FILE_RANGE_BYTES = 4 * 1024 * 1024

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
