import { useSyncExternalStore } from 'react'

export interface WorkbenchPreferences {
  compactTree: boolean
  compactFolders: boolean
  showDecorations: boolean
  showDotfiles: boolean
  showIgnoredFiles: boolean
  fileSortOrder: 'name' | 'type' | 'modified'
  fileSortDirection: 'asc' | 'desc'
  autoReveal: boolean
  deleteToTrash: boolean
  editorFontSize: number
  wordWrap: boolean
  quickDiffDecorations: boolean
}

const STORAGE_KEY = 'icode.desktop.workbench'

export const DEFAULT_WORKBENCH_PREFERENCES: WorkbenchPreferences = {
  compactTree: false,
  compactFolders: true,
  showDecorations: true,
  showDotfiles: true,
  showIgnoredFiles: false,
  fileSortOrder: 'name',
  fileSortDirection: 'asc',
  autoReveal: true,
  deleteToTrash: true,
  editorFontSize: 12,
  wordWrap: false,
  quickDiffDecorations: true,
}

function read(): WorkbenchPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return DEFAULT_WORKBENCH_PREFERENCES
    const parsed = JSON.parse(raw) as Partial<WorkbenchPreferences>
    return {
      compactTree: typeof parsed.compactTree === 'boolean' ? parsed.compactTree : DEFAULT_WORKBENCH_PREFERENCES.compactTree,
      compactFolders: typeof parsed.compactFolders === 'boolean' ? parsed.compactFolders : DEFAULT_WORKBENCH_PREFERENCES.compactFolders,
      showDecorations: typeof parsed.showDecorations === 'boolean' ? parsed.showDecorations : DEFAULT_WORKBENCH_PREFERENCES.showDecorations,
      showDotfiles: typeof parsed.showDotfiles === 'boolean' ? parsed.showDotfiles : DEFAULT_WORKBENCH_PREFERENCES.showDotfiles,
      showIgnoredFiles: typeof parsed.showIgnoredFiles === 'boolean' ? parsed.showIgnoredFiles : DEFAULT_WORKBENCH_PREFERENCES.showIgnoredFiles,
      fileSortOrder: parsed.fileSortOrder === 'name' || parsed.fileSortOrder === 'type' || parsed.fileSortOrder === 'modified'
        ? parsed.fileSortOrder
        : DEFAULT_WORKBENCH_PREFERENCES.fileSortOrder,
      fileSortDirection: parsed.fileSortDirection === 'asc' || parsed.fileSortDirection === 'desc'
        ? parsed.fileSortDirection
        : DEFAULT_WORKBENCH_PREFERENCES.fileSortDirection,
      autoReveal: typeof parsed.autoReveal === 'boolean' ? parsed.autoReveal : DEFAULT_WORKBENCH_PREFERENCES.autoReveal,
      deleteToTrash: typeof parsed.deleteToTrash === 'boolean' ? parsed.deleteToTrash : DEFAULT_WORKBENCH_PREFERENCES.deleteToTrash,
      editorFontSize: typeof parsed.editorFontSize === 'number'
        ? Math.min(18, Math.max(10, parsed.editorFontSize))
        : DEFAULT_WORKBENCH_PREFERENCES.editorFontSize,
      wordWrap: typeof parsed.wordWrap === 'boolean' ? parsed.wordWrap : DEFAULT_WORKBENCH_PREFERENCES.wordWrap,
      quickDiffDecorations: typeof parsed.quickDiffDecorations === 'boolean'
        ? parsed.quickDiffDecorations
        : DEFAULT_WORKBENCH_PREFERENCES.quickDiffDecorations,
    }
  } catch {
    return DEFAULT_WORKBENCH_PREFERENCES
  }
}

let current = read()
const listeners = new Set<() => void>()

export function getWorkbenchPreferences(): WorkbenchPreferences {
  return current
}

export function updateWorkbenchPreferences(patch: Partial<WorkbenchPreferences>): void {
  current = { ...current, ...patch }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Per-window preference only.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useWorkbenchPreferences(): WorkbenchPreferences {
  return useSyncExternalStore(subscribe, getWorkbenchPreferences, getWorkbenchPreferences)
}
