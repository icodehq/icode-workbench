import { normalizeAbsolutePath } from '@shared/terminal/links/file-link-paths'

/**
 * Shorten an absolute path inside `workspaceRoot` to a slash-separated
 * workspace-relative path. Relative paths, paths outside the workspace, and
 * calls without a root are returned unchanged.
 */
export function workspaceRelativePath(
  path: string,
  workspaceRoot: string | null | undefined,
): string {
  if (path === '' || workspaceRoot === undefined || workspaceRoot === null || workspaceRoot === '') {
    return path
  }
  const target = normalizeAbsolutePath(path)
  if (target === null) return path
  const root = normalizeAbsolutePath(workspaceRoot)
  if (root === null || root.rootKind !== target.rootKind) return path
  if (target.comparisonKey === root.comparisonKey) return path
  const baseKey = root.comparisonKey.endsWith('/')
    ? root.comparisonKey
    : `${root.comparisonKey}/`
  if (!target.comparisonKey.startsWith(baseKey)) return path
  const offset = root.normalized.endsWith('/')
    ? root.normalized.length
    : root.normalized.length + 1
  return target.normalized.slice(offset)
}
