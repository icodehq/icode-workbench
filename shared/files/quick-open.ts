import { listFiles } from '@shared/client/api/files'

const SKIP_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  '.venv',
  '__pycache__',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  'target',
])

export const QUICK_OPEN_LIMIT = 5000

const foldersByListing = new WeakMap<readonly string[], readonly string[]>()

/** Files plus every folder that holds one, as `dir/`, for pickers that mention folders. */
export function withFolderPaths(files: readonly string[]): readonly string[] {
  const cached = foldersByListing.get(files)
  if (cached !== undefined) return cached
  const folders = new Set<string>()
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash !== -1; slash = file.indexOf('/', slash + 1)) {
      folders.add(file.slice(0, slash + 1))
    }
  }
  const paths = folders.size === 0 ? files : [...files, ...folders]
  foldersByListing.set(files, paths)
  return paths
}

/** Splits a trailing `:line` suffix from a quick-open query. */
export function parseQuickOpenQuery(query: string): { path: string; line: number | null } {
  const match = /^(.*):(\d+)$/u.exec(query)
  if (match === null) return { path: query, line: null }
  const line = Number(match[2])
  if (!Number.isFinite(line) || line <= 0) return { path: query, line: null }
  return { path: match[1] ?? '', line }
}

/**
 * A forgiving subsequence score. Basename hits outrank path-only hits, and
 * shorter paths win ties so `src/main.ts` beats a deep vendored copy.
 */
export function fuzzyScore(path: string, query: string): number | null {
  if (query.length === 0) return 0
  const needle = query.toLowerCase()
  const haystack = path.toLowerCase()
  const basename = haystack.slice(haystack.lastIndexOf('/') + 1)
  let score = 0
  if (basename.startsWith(needle)) score += 1000
  else if (basename.includes(needle)) score += 500
  if (haystack.startsWith(needle)) score += 300

  let cursor = 0
  let previous = -2
  for (const character of needle) {
    const index = haystack.indexOf(character, cursor)
    if (index === -1) return null
    if (index === previous + 1) score += 20
    if (index >= haystack.length - basename.length) score += 5
    previous = index
    cursor = index + 1
  }
  return score - Math.min(200, path.length)
}

export interface QuickOpenResult {
  path: string
  line: number | null
  score: number
}

export function rankQuickOpen(
  paths: readonly string[],
  query: string,
  limit = 50,
): QuickOpenResult[] {
  const parsed = parseQuickOpenQuery(query)
  const needle = parsed.path.trim()
  const results: QuickOpenResult[] = []
  for (const path of paths) {
    const score = fuzzyScore(path, needle)
    if (score === null) continue
    results.push({ path, line: parsed.line, score })
  }
  results.sort((left, right) =>
    right.score - left.score || left.path.localeCompare(right.path))
  return results.slice(0, limit)
}

interface IndexEntry {
  paths: string[]
  builtAt: number
}

const indexCache = new Map<string, IndexEntry>()
const INDEX_TTL_MS = 30_000

export function invalidateFileIndex(hostId: string, worktreeId: string): void {
  indexCache.delete(`${hostId}\u0000${worktreeId}`)
}

/**
 * Builds a bounded recursive file index. Directory reads run four at a time;
 * skip directories and the file cap keep deep remote trees predictable.
 */
export async function buildFileIndex(
  hostId: string,
  worktreeId: string,
  options: { force?: boolean; onProgress?: (count: number) => void } = {},
): Promise<string[]> {
  const key = `${hostId}\u0000${worktreeId}`
  const cached = indexCache.get(key)
  if (!options.force && cached !== undefined && Date.now() - cached.builtAt < INDEX_TTL_MS) {
    return cached.paths
  }
  const files: string[] = []
  const visited = new Set<string>()
  let queue: string[] = ['']
  while (queue.length > 0 && files.length < QUICK_OPEN_LIMIT) {
    const batch = queue.splice(0, 4)
    queue = queue.filter((dir) => !visited.has(dir))
    const listings = await Promise.all(batch.map(async (dir) => {
      if (visited.has(dir)) return null
      visited.add(dir)
      try {
        return await listFiles(hostId, worktreeId, dir)
      } catch {
        return null
      }
    }))
    for (const listing of listings) {
      if (listing === null) continue
      for (const entry of listing.entries) {
        if (files.length >= QUICK_OPEN_LIMIT) break
        if (entry.kind === 'directory') {
          if (!SKIP_DIRECTORIES.has(entry.name) && !visited.has(entry.path)) queue.push(entry.path)
          continue
        }
        files.push(entry.path)
      }
    }
    options.onProgress?.(files.length)
  }
  indexCache.set(key, { paths: files, builtAt: Date.now() })
  return files
}
