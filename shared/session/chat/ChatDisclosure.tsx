import { useEffect, useId, useState, type ReactNode } from 'react'

import { usePrefersReducedMotion } from './use-prefers-reduced-motion'

const CLOSE_MS = 180

export interface ChatDisclosureProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  summary: ReactNode
  children: ReactNode
  className?: string
  summaryClassName?: string
  contentClassName?: string
  /** Put the rotating chevron before or after the summary; false for no chevron. */
  chevron?: 'start' | 'end' | false
  summaryTitle?: string
  /** Override the summary button's accessible name while keeping visible content. */
  summaryAriaLabel?: string
}

/**
 * One disclosure for tool runs, tool calls, and reasoning. Content mounts only
 * while open or closing, and the grid track animates so following rows move
 * with it instead of jumping. Reduced motion skips both.
 */
export function ChatDisclosure({
  open,
  onOpenChange,
  summary,
  children,
  className,
  summaryClassName,
  contentClassName,
  chevron = 'start',
  summaryTitle,
  summaryAriaLabel,
}: ChatDisclosureProps) {
  const reduced = usePrefersReducedMotion()
  const contentId = useId()
  const [mounted, setMounted] = useState(open)
  // Start expanded only for a disclosure that was already open on mount; an
  // opening one mounts closed for a frame so the grid track can transition.
  const [expanded, setExpanded] = useState(open)

  useEffect(() => {
    if (open) {
      if (reduced) {
        setMounted(true)
        setExpanded(true)
        return
      }
      setMounted(true)
      const frame = requestAnimationFrame(() => setExpanded(true))
      return () => cancelAnimationFrame(frame)
    }
    setExpanded(false)
    if (reduced) {
      setMounted(false)
      return
    }
    const timer = setTimeout(() => setMounted(false), CLOSE_MS)
    return () => clearTimeout(timer)
  }, [open, reduced])

  const chevronNode = chevron === false
    ? null
    : <span className="chat-disclosure-chevron" aria-hidden="true">›</span>

  return (
    <div
      className={`chat-disclosure${expanded ? ' is-open' : ''}${className === undefined ? '' : ' ' + className}`}
    >
      <button
        type="button"
        className={`chat-disclosure-summary${summaryClassName === undefined ? '' : ' ' + summaryClassName}`}
        aria-expanded={open}
        aria-controls={contentId}
        aria-label={summaryAriaLabel}
        title={summaryTitle}
        onClick={() => onOpenChange(!open)}
      >
        {chevron === 'start' ? chevronNode : null}
        {summary}
        {chevron === 'end' ? chevronNode : null}
      </button>
      <div
        id={contentId}
        className={`chat-disclosure-content${contentClassName === undefined ? '' : ' ' + contentClassName}`}
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div className="chat-disclosure-inner">{mounted ? children : null}</div>
      </div>
    </div>
  )
}
