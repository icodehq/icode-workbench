import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BOT_FOLDERS_STORAGE_KEY,
  backupInvalidLayout,
  emptyLayout,
  parseStoredLayout,
  readStoredLayout,
  writeStoredLayout,
  type BotFolderLayout,
} from './bot-folders'

export interface BotFoldersStore {
  layout: BotFolderLayout
  update: (updater: (current: BotFolderLayout) => BotFolderLayout) => void
}

function initialLayout(): BotFolderLayout {
  if (typeof window === 'undefined') return emptyLayout()
  return readStoredLayout(window.localStorage)
}

/**
 * Local-only folder layout backed by `localStorage["icode.web.botFolders.v1"]`.
 * Writes happen on every change and `storage` events keep other windows in sync.
 */
export function useBotFolders(): BotFoldersStore {
  const [layout, setLayout] = useState<BotFolderLayout>(initialLayout)
  const layoutRef = useRef(layout)

  const update = useCallback((updater: (current: BotFolderLayout) => BotFolderLayout) => {
    const previous = layoutRef.current
    const next = updater(previous)
    if (next === previous) return
    layoutRef.current = next
    if (typeof window !== 'undefined') writeStoredLayout(window.localStorage, next)
    setLayout(next)
  }, [])

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (typeof window !== 'undefined' && event.storageArea !== null && event.storageArea !== window.localStorage) {
        return
      }
      if (event.key !== null && event.key !== BOT_FOLDERS_STORAGE_KEY) return
      if (event.key === null) {
        const empty = emptyLayout()
        layoutRef.current = empty
        setLayout(empty)
        return
      }
      const parsed = parseStoredLayout(event.newValue)
      if (parsed.invalid) {
        if (event.newValue !== null && typeof window !== 'undefined') {
          backupInvalidLayout(window.localStorage, event.newValue)
        }
        const empty = emptyLayout()
        layoutRef.current = empty
        setLayout(empty)
        return
      }
      layoutRef.current = parsed.layout
      setLayout(parsed.layout)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  return { layout, update }
}
