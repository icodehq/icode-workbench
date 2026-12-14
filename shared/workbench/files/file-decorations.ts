import type { GitStatus, GitStatusEntry } from '@shared/client/types/git'

export type FileDecoration = {
  letter: string
  tone: string
  title: string
}

export type FileDecorations = {
  files: Map<string, FileDecoration>
  folders: Set<string>
}

export const EMPTY_DECORATIONS: FileDecorations = { files: new Map(), folders: new Set() }

function decorationFor(entry: GitStatusEntry): FileDecoration {
  switch (entry.status) {
    case 'added':
      return { letter: 'A', tone: 'text-success', title: 'Added' }
    case 'untracked':
      return { letter: 'U', tone: 'text-success', title: 'Untracked' }
    case 'deleted':
      return { letter: 'D', tone: 'text-danger', title: 'Deleted' }
    case 'renamed':
      return { letter: 'R', tone: 'text-accent', title: 'Renamed' }
    case 'copied':
      return { letter: 'C', tone: 'text-accent', title: 'Copied' }
    case 'unmerged':
      return { letter: '!', tone: 'text-danger', title: 'Conflict' }
    default:
      return { letter: 'M', tone: 'text-warning', title: 'Modified' }
  }
}

function ancestorsOf(path: string): string[] {
  const segments = path.split('/')
  const result: string[] = []
  let prefix = ''
  for (let index = 0; index < segments.length - 1; index += 1) {
    prefix = prefix === '' ? (segments[index] ?? '') : `${prefix}/${segments[index] ?? ''}`
    result.push(prefix)
  }
  return result
}

/**
 * Decorates files and their ancestor folders from one status snapshot. The
 * worktree projection wins over the index, so a partially staged file still
 * shows the unstaged change the editor is looking at.
 */
export function buildFileDecorations(status: GitStatus | null): FileDecorations {
  if (status === null) return EMPTY_DECORATIONS
  const files = new Map<string, FileDecoration>()
  const apply = (entries: readonly GitStatusEntry[]): void => {
    for (const entry of entries) files.set(entry.path, decorationFor(entry))
  }
  apply(status.staged)
  apply(status.unstaged)
  apply(status.untracked)
  apply(status.conflicted)

  const folders = new Set<string>()
  for (const path of files.keys()) {
    for (const ancestor of ancestorsOf(path)) folders.add(ancestor)
  }
  return { files, folders }
}
