import { useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Menu, type MenuAnchor } from '@shared/ui'
import { useT } from '@shared/i18n'
import type { PreviewAnnotation, PreviewAnnotationIntent, PreviewChatTarget } from './types'
import { normalizeAnnotationComment, previewElementLabel } from './validate'

function IntentToggle({
  value,
  onChange,
}: {
  value: PreviewAnnotationIntent
  onChange: (value: PreviewAnnotationIntent) => void
}) {
  const t = useT()
  return (
    <div className="flex items-center gap-1">
      {(['change', 'question'] as const).map((intent) => (
        <button
          key={intent}
          type="button"
          aria-pressed={value === intent}
          onClick={() => onChange(intent)}
          className={`h-6 rounded-[3px] px-1.5 text-[10px] transition-colors ${
            value === intent ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'
          }`}
        >
          {intent === 'change' ? t('Change') : t('Question')}
        </button>
      ))}
    </div>
  )
}

export function PreviewAnnotationTray({
  annotations,
  includeDetails,
  onIncludeDetails,
  copied,
  onCopy,
  onClose,
  onHighlight,
  onRemove,
  onClear,
  onUpdate,
  chatTargets,
  onSendToChat,
  chatNotice,
}: {
  annotations: PreviewAnnotation[]
  includeDetails: boolean
  onIncludeDetails: (value: boolean) => void
  copied: boolean
  onCopy: () => void
  onClose: () => void
  onHighlight: (annotation: PreviewAnnotation) => void
  onRemove: (id: string) => void
  onClear: () => void
  onUpdate: (id: string, comment: string, intent: PreviewAnnotationIntent) => boolean
  chatTargets: PreviewChatTarget[]
  onSendToChat: (target: PreviewChatTarget) => void
  chatNotice: 'ok' | 'error' | null
}) {
  const t = useT()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editComment, setEditComment] = useState('')
  const [editIntent, setEditIntent] = useState<PreviewAnnotationIntent>('change')
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null)

  function startEdit(annotation: PreviewAnnotation): void {
    setEditingId(annotation.id)
    setEditComment(annotation.comment)
    setEditIntent(annotation.intent)
  }

  function saveEdit(id: string): void {
    if (onUpdate(id, editComment, editIntent)) setEditingId(null)
  }

  function sendToChat(event: ReactMouseEvent<HTMLButtonElement>): void {
    if (chatTargets.length === 0) return
    if (chatTargets.length === 1) {
      const target = chatTargets[0]
      if (target) onSendToChat(target)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    setMenuAnchor({ x: rect.left, y: rect.bottom + 4, element: event.currentTarget })
  }

  return (
    <div
      data-preview-annotation-tray=""
      className="file-content-enter absolute bottom-2 right-2 z-20 flex max-h-[70%] w-[min(22rem,calc(100%-1rem))] flex-col overflow-hidden rounded-lg border border-line bg-panel/95 shadow-card backdrop-blur-md"
    >
      <div className="flex items-center gap-2 border-b border-line px-2.5 py-2">
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink">
          {t('Annotations ({count})', { count: annotations.length })}
        </span>
        <button
          type="button"
          aria-label={t('Close annotations')}
          title={t('Close annotations')}
          onClick={onClose}
          className="rounded px-1 py-0.5 text-[11px] text-muted transition-colors hover:bg-panel-raised hover:text-ink"
        >
          ×
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-2.5 py-1.5 text-[10px]">
        <button
          type="button"
          onClick={onCopy}
          className="rounded px-1.5 py-0.5 text-muted transition-colors hover:bg-panel-raised hover:text-ink"
        >
          {copied ? t('Copied') : t('Copy feedback')}
        </button>
        <button
          type="button"
          disabled={chatTargets.length === 0}
          title={chatTargets.length === 0 ? t('Open a chat session to add feedback') : undefined}
          onClick={sendToChat}
          className="rounded px-1.5 py-0.5 text-muted transition-colors hover:bg-panel-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        >
          {t('Add to chat')}
        </button>
        <button
          type="button"
          onClick={onClear}
          className="rounded px-1.5 py-0.5 text-muted transition-colors hover:bg-danger/10 hover:text-danger"
        >
          {t('Clear')}
        </button>
        <span className="min-w-0 flex-1" />
        <label className="flex cursor-pointer items-center gap-1 text-muted">
          <input
            type="checkbox"
            checked={includeDetails}
            onChange={(event) => onIncludeDetails(event.target.checked)}
            className="h-3 w-3"
          />
          {t('Include page details')}
        </label>
      </div>
      {chatNotice !== null ? (
        <p
          role="status"
          className={`border-b border-line px-2.5 py-1 text-[10px] ${
            chatNotice === 'error' ? 'bg-danger/10 text-danger' : 'bg-success/10 text-success'
          }`}
        >
          {chatNotice === 'error'
            ? t('Could not add feedback to that chat session.')
            : t('Added to chat.')}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {annotations.map((annotation, index) => (
          <div key={annotation.id} className="rounded">
            {editingId === annotation.id ? (
              <div className="m-0.5 flex flex-col gap-1.5 rounded border border-line bg-canvas p-2">
                <p className="truncate text-[10px] font-medium text-ink">
                  {previewElementLabel(annotation.payload)}
                </p>
                <textarea
                  autoFocus
                  value={editComment}
                  maxLength={2000}
                  rows={2}
                  aria-label={t('Annotation comment')}
                  onChange={(event) => setEditComment(event.target.value)}
                  className="w-full resize-none rounded border border-line bg-panel px-2 py-1 text-[11px] text-ink outline-none focus:border-line-strong"
                />
                <div className="flex items-center gap-1">
                  <IntentToggle value={editIntent} onChange={setEditIntent} />
                  <span className="min-w-0 flex-1" />
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="rounded px-1.5 py-0.5 text-[10px] text-muted hover:bg-panel-raised hover:text-ink"
                  >
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={normalizeAnnotationComment(editComment) === ''}
                    onClick={() => saveEdit(annotation.id)}
                    className="rounded bg-ink px-1.5 py-0.5 text-[10px] text-canvas hover:opacity-90 disabled:opacity-40"
                  >
                    {t('Save')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="group flex items-start gap-1.5 rounded px-1.5 py-1.5 transition-colors hover:bg-panel-raised">
                <button
                  type="button"
                  onClick={() => onHighlight(annotation)}
                  title={annotation.payload.target.selector}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ink text-[9px] font-semibold text-canvas">
                      {index + 1}
                    </span>
                    <span className="truncate text-[11px] font-medium text-ink">
                      {previewElementLabel(annotation.payload)}
                    </span>
                    <span className="shrink-0 rounded border border-line px-1 text-[9px] text-muted">
                      {annotation.intent === 'question' ? t('Question') : t('Change')}
                    </span>
                  </span>
                  <span className="mt-0.5 block whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted">
                    {annotation.comment}
                  </span>
                </button>
                <span className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    aria-label={t('Edit annotation')}
                    title={t('Edit annotation')}
                    onClick={() => startEdit(annotation)}
                    className="rounded px-1 py-0.5 text-[9px] text-muted transition-colors hover:bg-panel hover:text-ink"
                  >
                    {t('Edit')}
                  </button>
                  <button
                    type="button"
                    aria-label={t('Delete annotation')}
                    title={t('Delete annotation')}
                    onClick={() => onRemove(annotation.id)}
                    className="rounded px-1 py-0.5 text-[9px] text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                  >
                    {t('Delete')}
                  </button>
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
      <Menu
        open={menuAnchor !== null}
        anchor={menuAnchor}
        items={chatTargets.map((target) => ({
          key: target.tabKey,
          label: target.title || target.sessionId,
          onSelect: () => {
            setMenuAnchor(null)
            onSendToChat(target)
          },
        }))}
        onClose={() => setMenuAnchor(null)}
        ariaLabel={t('Send feedback to chat')}
      />
    </div>
  )
}
