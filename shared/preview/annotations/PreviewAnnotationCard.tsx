import { useEffect, useRef } from 'react'
import { Button } from '@shared/ui'
import { useT } from '@shared/i18n'
import type { PreviewGrabPayload, PreviewGrabRect } from './types'
import { normalizeAnnotationComment, previewElementLabel } from './validate'

const CARD_WIDTH = 320
const CARD_HEIGHT = 248
const CARD_MARGIN = 10

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

export function pendingCardPosition(
  rect: PreviewGrabRect,
  container: { width: number; height: number },
): { left: number; top: number } {
  const width = container.width > 0 ? container.width : 720
  const height = container.height > 0 ? container.height : 480
  const right = rect.x + rect.width
  const bottom = rect.y + rect.height
  const spaces = {
    bottom: height - bottom,
    top: rect.y,
    right: width - right,
    left: rect.x,
  }
  const sides = ['bottom', 'top', 'right', 'left'] as const
  const fits = (side: typeof sides[number]): boolean => {
    if (side === 'bottom' || side === 'top') return spaces[side] >= CARD_HEIGHT + CARD_MARGIN
    return spaces[side] >= CARD_WIDTH + CARD_MARGIN
  }
  const side = sides.find(fits) ?? (spaces.bottom >= spaces.top ? 'bottom' : 'top')
  let left = rect.x
  let top = rect.y
  if (side === 'bottom') top = bottom + CARD_MARGIN
  else if (side === 'top') top = rect.y - CARD_HEIGHT - CARD_MARGIN
  else if (side === 'right') {
    left = right + CARD_MARGIN
    top = rect.y
  } else {
    left = rect.x - CARD_WIDTH - CARD_MARGIN
    top = rect.y
  }
  return {
    left: clamp(left, CARD_MARGIN, Math.max(CARD_MARGIN, width - CARD_WIDTH - CARD_MARGIN)),
    top: clamp(top, CARD_MARGIN, Math.max(CARD_MARGIN, height - CARD_HEIGHT - CARD_MARGIN)),
  }
}

export function PreviewAnnotationCard({
  payload,
  rect,
  container,
  comment,
  intent,
  disabled = false,
  onComment,
  onIntent,
  onAdd,
  onCancel,
}: {
  payload: PreviewGrabPayload
  rect: PreviewGrabRect
  container: { width: number; height: number }
  comment: string
  intent: 'change' | 'question'
  disabled?: boolean
  onComment: (value: string) => void
  onIntent: (intent: 'change' | 'question') => void
  onAdd: () => void
  onCancel: () => void
}) {
  const t = useT()
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const position = pendingCardPosition(rect, container)

  useEffect(() => {
    inputRef.current?.focus()
  }, [payload.target.selector])

  return (
    <div
      role="dialog"
      aria-label={t('New annotation')}
      data-preview-annotation-card=""
      className="file-content-enter absolute z-30 flex max-w-[calc(100%-1.25rem)] flex-col gap-2 rounded-lg border border-line bg-panel/95 p-3 shadow-card backdrop-blur-md"
      style={{ left: position.left, top: position.top, width: CARD_WIDTH }}
    >
      <div className="min-w-0">
        <p className="truncate text-[11px] font-medium text-ink" title={payload.target.selector}>
          {previewElementLabel(payload)}
        </p>
        <p className="truncate font-mono text-[10px] text-muted" title={payload.target.selector}>
          {payload.target.selector}
        </p>
      </div>
      <textarea
        ref={inputRef}
        value={comment}
        maxLength={2000}
        rows={3}
        placeholder={t('Describe the change or question…')}
        aria-label={t('Annotation comment')}
        onChange={(event) => onComment(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
            return
          }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !disabled) {
            event.preventDefault()
            onAdd()
          }
        }}
        className="w-full resize-none rounded border border-line bg-canvas px-2 py-1.5 text-[11px] leading-relaxed text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-line-strong"
      />
      <div className="flex items-center gap-1">
        {(['change', 'question'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={intent === value}
            onClick={() => onIntent(value)}
            className={`h-6 rounded-[3px] px-1.5 text-[10px] transition-colors ${
              intent === value ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'
            }`}
          >
            {value === 'change' ? t('Change') : t('Question')}
          </button>
        ))}
        <span className="min-w-0 flex-1" />
        <button
          type="button"
          onClick={onCancel}
          className="h-6 rounded px-1.5 text-[10px] text-muted transition-colors hover:bg-panel-raised hover:text-ink"
        >
          {t('Cancel')}
        </button>
        <Button
          size="sm"
          disabled={disabled || normalizeAnnotationComment(comment) === ''}
          onClick={onAdd}
        >
          {t('Add')}
        </Button>
      </div>
    </div>
  )
}
