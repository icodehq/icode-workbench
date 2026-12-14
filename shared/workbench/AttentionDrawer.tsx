import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { relativeAge, type AttentionItem, type AttentionTone } from '@shared/workbench/attention'
import { useT } from '@shared/i18n'
import { sessionPrimaryLabel } from '@shared/workbench/tree-model'

const DOT_CLASS: Record<AttentionTone, string> = {
  danger: 'bg-danger',
  warning: 'bg-warning',
  success: 'bg-success',
}

const TEXT_CLASS: Record<AttentionTone, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  success: 'text-success',
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export interface AttentionDrawerProps {
  open: boolean
  needsYou: AttentionItem[]
  finished: AttentionItem[]
  onClose: () => void
  onOpen: (item: AttentionItem) => void
  onDismiss: (item: AttentionItem) => void
}

function AttentionRow({
  item,
  now,
  onOpen,
  onDismiss,
}: {
  item: AttentionItem
  now: number
  onOpen: (item: AttentionItem) => void
  onDismiss: (item: AttentionItem) => void
}) {
  const t = useT()
  return (
    <div className="group flex items-start gap-2 px-4 py-2 transition-colors hover:bg-panel-raised/70">
      <button
        type="button"
        onClick={() => onOpen(item)}
        title={`${sessionPrimaryLabel(item.session)} — ${item.host.name}`}
        className="flex min-w-0 flex-1 items-start gap-2.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <span aria-hidden="true" className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASS[item.tone]}`} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
              {sessionPrimaryLabel(item.session)}
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
              {relativeAge(item.at, now)}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] leading-snug">
            <span className={`shrink-0 font-medium ${TEXT_CLASS[item.tone]}`}>{item.label}</span>
            <span className="truncate text-muted">· {item.host.name}</span>
          </span>
        </span>
      </button>
      {item.dismissible ? (
        <button
          type="button"
          aria-label={t('Dismiss')}
          title={t('Dismiss')}
          onClick={() => onDismiss(item)}
          className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded text-[13px] leading-none text-muted opacity-0 transition-[opacity,background-color,color] hover:bg-panel-raised hover:text-ink focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent group-hover:opacity-100"
        >
          <span aria-hidden="true">×</span>
        </button>
      ) : null}
    </div>
  )
}

export function AttentionDrawer({
  open,
  needsYou,
  finished,
  onClose,
  onOpen,
  onDismiss,
}: AttentionDrawerProps) {
  const t = useT()
  const [now, setNow] = useState(() => Date.now())
  const panelRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    return () => {
      const target = restoreFocus.current
      restoreFocus.current = null
      if (target !== null && target.isConnected) target.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  const empty = needsYou.length === 0 && finished.length === 0

  return createPortal(
    <div className="fixed inset-0 z-[85]" role="dialog" aria-modal="true" aria-label={t('Attention')}>
      <button
        type="button"
        aria-label={t('Close')}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/15 focus-visible:outline-none"
      />
      <aside
        ref={panelRef}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          const focusable = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE)
          if (!focusable || focusable.length === 0) return
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (!first || !last) return
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }}
        className="absolute inset-y-0 right-0 flex w-[380px] max-w-[calc(100vw-24px)] flex-col border-l border-line bg-panel shadow-[-12px_0_40px_rgba(0,0,0,0.14)]"
      >
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
          <span className="text-[14px] font-medium text-ink">{t('Attention')}</span>
          {needsYou.length > 0 ? (
            <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-ink px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-canvas">
              {needsYou.length}
            </span>
          ) : null}
          <button
            ref={closeRef}
            type="button"
            aria-label={t('Close')}
            title={t('Close')}
            onClick={onClose}
            className="ml-auto grid h-7 w-7 place-items-center rounded text-[13px] leading-none text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          {empty ? (
            <div className="px-6 py-16 text-center">
              <p className="text-[13px] font-medium text-ink">{t('All caught up')}</p>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                {t('Sessions waiting for you will appear here.')}
              </p>
            </div>
          ) : null}
          {needsYou.length > 0 ? (
            <section aria-label={t('Needs attention')}>
              <div className="flex h-8 items-center px-4 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                {t('Needs you')}
              </div>
              {needsYou.map((item) => (
                <AttentionRow
                  key={item.key}
                  item={item}
                  now={now}
                  onOpen={onOpen}
                  onDismiss={onDismiss}
                />
              ))}
            </section>
          ) : null}
          {finished.length > 0 ? (
            <section aria-label={t('Recently finished')} className={needsYou.length > 0 ? 'mt-4' : ''}>
              <div className="flex h-8 items-center px-4 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                {t('Recently finished')}
              </div>
              {finished.map((item) => (
                <AttentionRow
                  key={item.key}
                  item={item}
                  now={now}
                  onOpen={onOpen}
                  onDismiss={onDismiss}
                />
              ))}
            </section>
          ) : null}
        </div>
      </aside>
    </div>,
    document.body,
  )
}
