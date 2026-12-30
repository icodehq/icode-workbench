import { useCallback, useEffect, useMemo, useState, type DragEvent as ReactDragEvent } from 'react'
import {
  applyFolderDrop,
  autoScrollDelta,
  classifyFolderDropBand,
  classifyRowDropBand,
  folderSlot,
  type BotFolderDragSource,
  type BotFolderDropTarget,
  type BotFolderLayout,
  type RowDropBand,
} from './bot-folders'

export interface FolderDropHint {
  hint: RowDropBand | null
  into: boolean
}

export interface BotFolderDrag {
  source: BotFolderDragSource | null
  dropTarget: BotFolderDropTarget | null
  isDraggingRow: (rowKey: string) => boolean
  rowDropHint: (rowKey: string) => RowDropBand | null
  folderDropHint: (folderId: string) => FolderDropHint
  rootEndActive: boolean
  beginDrag: (event: ReactDragEvent<HTMLElement>, source: BotFolderDragSource) => void
  endDrag: () => void
  folderDragOver: (event: ReactDragEvent<HTMLElement>, folderId: string) => void
  folderDragLeave: (event: ReactDragEvent<HTMLElement>) => void
  folderDrop: (event: ReactDragEvent<HTMLElement>, folderId: string) => void
  rowDragOver: (event: ReactDragEvent<HTMLElement>, rowKey: string) => void
  rowDragLeave: (event: ReactDragEvent<HTMLElement>) => void
  rowDrop: (event: ReactDragEvent<HTMLElement>, rowKey: string) => void
  rootEndDragOver: (event: ReactDragEvent<HTMLElement>) => void
  rootEndDragLeave: (event: ReactDragEvent<HTMLElement>) => void
  rootEndDrop: (event: ReactDragEvent<HTMLElement>) => void
}

function sourceId(source: BotFolderDragSource): string {
  return source.kind === 'folder' ? folderSlot(source.folderId) : source.key
}

function sameDropTarget(left: BotFolderDropTarget | null, right: BotFolderDropTarget | null): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case 'folder-band':
      return right.kind === 'folder-band'
        && left.folderId === right.folderId && left.position === right.position
    case 'folder-into':
      return right.kind === 'folder-into' && left.folderId === right.folderId
    case 'row-band':
      return right.kind === 'row-band' && left.key === right.key && left.position === right.position
    case 'root-end':
      return true
  }
}

function pointerInside(event: ReactDragEvent<HTMLElement>): boolean {
  const related = event.relatedTarget
  return related instanceof Node && event.currentTarget.contains(related)
}

function scrollForPointer(event: ReactDragEvent<HTMLElement>): void {
  const scroller = event.currentTarget.closest('[data-sidebar-bots-scroll]')
  if (!(scroller instanceof HTMLElement)) return
  const rect = scroller.getBoundingClientRect()
  const delta = autoScrollDelta(event.clientY, rect.top, rect.bottom)
  if (delta !== 0) scroller.scrollTop += delta
}

export function useBotFolderDrag(
  layout: BotFolderLayout,
  onDropLayout: (source: BotFolderDragSource, target: BotFolderDropTarget) => void,
): BotFolderDrag {
  const [source, setSource] = useState<BotFolderDragSource | null>(null)
  const [dropTarget, setDropTarget] = useState<BotFolderDropTarget | null>(null)

  const endDrag = useCallback(() => {
    setSource(null)
    setDropTarget(null)
  }, [])

  useEffect(() => {
    if (source === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setSource(null)
      setDropTarget(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [source])

  const beginDrag = useCallback((event: ReactDragEvent<HTMLElement>, next: BotFolderDragSource) => {
    if (event.dataTransfer !== null && event.dataTransfer !== undefined) {
      event.dataTransfer.effectAllowed = 'move'
      try {
        event.dataTransfer.setData('application/x-icode-bot-folder', sourceId(next))
      } catch {
        // Older engines require a text payload alongside custom types.
        event.dataTransfer.setData('text/plain', sourceId(next))
      }
    }
    setSource(next)
    setDropTarget(null)
  }, [])

  const accept = useCallback((
    event: ReactDragEvent<HTMLElement>,
    candidate: BotFolderDropTarget | null,
  ): void => {
    if (source === null) return
    if (candidate === null || applyFolderDrop(layout, source, candidate) === null) {
      setDropTarget((current) => (current === null ? current : null))
      return
    }
    event.preventDefault()
    if (event.dataTransfer !== null && event.dataTransfer !== undefined) {
      event.dataTransfer.dropEffect = 'move'
    }
    setDropTarget((current) => (sameDropTarget(current, candidate) ? current : candidate))
    scrollForPointer(event)
  }, [layout, source])

  const folderCandidate = useCallback((
    event: ReactDragEvent<HTMLElement>,
    folderId: string,
    draggingFolder: boolean,
  ): BotFolderDropTarget | null => {
    const rect = event.currentTarget.getBoundingClientRect()
    const band = classifyFolderDropBand(event.clientY - rect.top, rect.height, draggingFolder)
    if (band === 'before' || band === 'after') {
      return { kind: 'folder-band', folderId, position: band }
    }
    if (band === 'into') return { kind: 'folder-into', folderId }
    return null
  }, [])

  const rowCandidate = useCallback((event: ReactDragEvent<HTMLElement>, rowKey: string): BotFolderDropTarget => {
    const rect = event.currentTarget.getBoundingClientRect()
    const position = classifyRowDropBand(event.clientY - rect.top, rect.height)
    return { kind: 'row-band', key: rowKey, position }
  }, [])

  const folderDragOver = useCallback((event: ReactDragEvent<HTMLElement>, folderId: string) => {
    if (source === null) return
    accept(event, folderCandidate(event, folderId, source.kind === 'folder'))
  }, [accept, folderCandidate, source])

  const folderDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (pointerInside(event)) return
    setDropTarget((current) => (current === null ? current : null))
  }, [])

  const folderDrop = useCallback((event: ReactDragEvent<HTMLElement>, folderId: string) => {
    if (source === null) return
    const candidate = folderCandidate(event, folderId, source.kind === 'folder')
    if (candidate !== null && applyFolderDrop(layout, source, candidate) !== null) {
      event.preventDefault()
      onDropLayout(source, candidate)
    }
    endDrag()
  }, [endDrag, folderCandidate, layout, onDropLayout, source])

  const rowDragOver = useCallback((event: ReactDragEvent<HTMLElement>, rowKey: string) => {
    if (source === null) return
    accept(event, rowCandidate(event, rowKey))
  }, [accept, rowCandidate, source])

  const rowDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (pointerInside(event)) return
    setDropTarget((current) => (current === null ? current : null))
  }, [])

  const rowDrop = useCallback((event: ReactDragEvent<HTMLElement>, rowKey: string) => {
    if (source === null) return
    const candidate = rowCandidate(event, rowKey)
    if (applyFolderDrop(layout, source, candidate) !== null) {
      event.preventDefault()
      onDropLayout(source, candidate)
    }
    endDrag()
  }, [endDrag, layout, onDropLayout, rowCandidate, source])

  const rootEndDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (source === null) return
    accept(event, { kind: 'root-end' })
  }, [accept, source])

  const rootEndDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (pointerInside(event)) return
    setDropTarget((current) => (current === null ? current : null))
  }, [])

  const rootEndDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (source === null) return
    const candidate: BotFolderDropTarget = { kind: 'root-end' }
    if (applyFolderDrop(layout, source, candidate) !== null) {
      event.preventDefault()
      onDropLayout(source, candidate)
    }
    endDrag()
  }, [endDrag, layout, onDropLayout, source])

  return useMemo<BotFolderDrag>(() => ({
    source,
    dropTarget,
    isDraggingRow: (rowKey: string) => source !== null && sourceId(source) === rowKey,
    rowDropHint: (rowKey: string) => (
      dropTarget?.kind === 'row-band' && dropTarget.key === rowKey ? dropTarget.position : null
    ),
    folderDropHint: (folderId: string): FolderDropHint => {
      if (dropTarget?.kind === 'folder-band' && dropTarget.folderId === folderId) {
        return { hint: dropTarget.position, into: false }
      }
      if (dropTarget?.kind === 'folder-into' && dropTarget.folderId === folderId) {
        return { hint: null, into: true }
      }
      return { hint: null, into: false }
    },
    rootEndActive: dropTarget?.kind === 'root-end',
    beginDrag,
    endDrag,
    folderDragOver,
    folderDragLeave,
    folderDrop,
    rowDragOver,
    rowDragLeave,
    rowDrop,
    rootEndDragOver,
    rootEndDragLeave,
    rootEndDrop,
  }), [
    beginDrag, dropTarget, endDrag, folderDragLeave, folderDragOver, folderDrop,
    rootEndDragLeave, rootEndDragOver, rootEndDrop, rowDragLeave, rowDragOver, rowDrop, source,
  ])
}
