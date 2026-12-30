import { useLayoutEffect, useRef, useState } from 'react'

import {
  chatPathAccessibleLabel,
  chatPathTooltip,
  shortenDirectory,
  splitDisplayPath,
} from '@shared/chat/file-path'
import { useT } from '@shared/i18n'

export interface ChatFilePathProps {
  /** Workspace-relative or shortened display path. */
  displayPath: string
  /** Raw provider path, retained for tooltips and tests. */
  rawPath?: string
  /** Normalized absolute path when known. */
  absolutePath?: string
  /** True when the path lies outside the known workspace root. */
  outsideWorkspace?: boolean
  /** Extra layout class for the surrounding row. */
  className?: string
  /** Keep the muted, struck-through old-path treatment for renames. */
  old?: boolean
  /**
   * Deterministic directory budget for tests and fixed-width contexts.
   * Production rows measure the available width instead.
   */
  maxDirectoryChars?: number
}

function measureCharWidth(element: HTMLElement, nameWidth: number, nameLength: number): number {
  const style = window.getComputedStyle(element)
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (context !== null) {
    const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily]
      .filter((part) => part !== '' && part !== undefined)
      .join(' ')
    context.font = font
    const width = context.measureText('M').width
    if (Number.isFinite(width) && width > 0) return width
  }
  if (nameLength > 0 && nameWidth > 0) return nameWidth / nameLength
  return 7
}

/**
 * One file path with a muted directory and primary file name. Only the
 * directory shrinks (middle ellipsis) when space is tight; the file name stays
 * fully visible, and `+N −N` / disclosure chevrons keep their space because
 * this root shrinks inside the flex row.
 */
export function ChatFilePath({
  displayPath,
  rawPath = displayPath,
  absolutePath,
  outsideWorkspace = false,
  className,
  old = false,
  maxDirectoryChars,
}: ChatFilePathProps) {
  const translate = useT()
  const { directory, name } = splitDisplayPath(displayPath)
  const textRef = useRef<HTMLSpanElement | null>(null)
  const nameRef = useRef<HTMLSpanElement | null>(null)
  const [truncatedDirectory, setTruncatedDirectory] = useState<string | null>(null)

  useLayoutEffect(() => {
    if (maxDirectoryChars !== undefined) {
      setTruncatedDirectory(null)
      return
    }
    const container = textRef.current
    if (container === null || directory === '') {
      setTruncatedDirectory(null)
      return
    }
    const update = (): void => {
      const available = container.clientWidth
      if (available <= 0) {
        setTruncatedDirectory(null)
        return
      }
      const nameWidth = name === '' ? 0 : (nameRef.current?.getBoundingClientRect().width ?? 0)
      const directoryBudget = available - nameWidth
      if (directoryBudget <= 0) {
        const next = shortenDirectory(directory, 2)
        setTruncatedDirectory((previous) => (previous === next ? previous : next))
        return
      }
      const charWidth = measureCharWidth(container, nameWidth, name.length)
      const maxChars = Math.max(2, Math.floor(directoryBudget / charWidth))
      const next = shortenDirectory(directory, maxChars)
      setTruncatedDirectory((previous) => {
        if (next === directory) return previous === null ? previous : null
        return previous === next ? previous : next
      })
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(container)
    return () => observer.disconnect()
  }, [directory, name, maxDirectoryChars])

  const shownDirectory = maxDirectoryChars !== undefined
    ? shortenDirectory(directory, maxDirectoryChars)
    : (truncatedDirectory ?? directory)
  const tooltip = chatPathTooltip(displayPath, absolutePath)
  const accessibleLabel = chatPathAccessibleLabel(displayPath, absolutePath)
  const rootClass = [
    'chat-path',
    old ? 'chat-path-old' : '',
    className ?? '',
  ].filter((part) => part !== '').join(' ')

  return (
    <span
      className={rootClass}
      title={tooltip}
      aria-label={accessibleLabel}
      data-chat-path="true"
      data-raw-path={rawPath}
      data-display-path={displayPath}
      {...(absolutePath === undefined || absolutePath === ''
        ? {}
        : { 'data-full-path': absolutePath })}
      {...(outsideWorkspace ? { 'data-outside-workspace': 'true' } : {})}
    >
      <span ref={textRef} className="chat-path-text">
        {shownDirectory !== '' ? <span className="chat-path-dir">{shownDirectory}</span> : null}
        {name !== '' ? <span ref={nameRef} className="chat-path-name">{name}</span> : null}
      </span>
      {outsideWorkspace ? (
        <span
          className="chat-path-outside"
          title={translate('Outside workspace')}
          aria-label={translate('Outside workspace')}
        >
          {translate('outside')}
        </span>
      ) : null}
    </span>
  )
}
