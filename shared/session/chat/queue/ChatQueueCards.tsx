import { useState } from 'react'

import type { ChatQueueItem, ChatQueuePause } from '@shared/client/types/chat'

export interface ChatQueueCardsProps {
  items: ChatQueueItem[]
  pause: ChatQueuePause | null
  busy: boolean
  canSteer: boolean
  /** Optional seat target shown on each card (Group room queues). */
  targetLabel?: string
  translate: (key: string, vars?: Record<string, string | number>) => string
  onEdit: (queueId: string, text: string) => Promise<void>
  onDelete: (queueId: string) => Promise<void>
  onSteer: (queueId: string) => Promise<void>
  onSend: (queueId: string) => Promise<void>
  onResume: () => void
}

function pauseLabel(pause: ChatQueuePause, translate: (key: string) => string): string {
  switch (pause.reason) {
    case 'stopped':
      return translate('Paused after stop')
    case 'failed':
      return translate('Paused after failure')
    case 'restarted':
      return translate('Paused after restart')
    default:
      return translate('Paused')
  }
}

export function ChatQueueCards({
  items,
  pause,
  busy,
  canSteer,
  targetLabel,
  translate,
  onEdit,
  onDelete,
  onSteer,
  onSend,
  onResume,
}: ChatQueueCardsProps) {
  const [editing, setEditing] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  if (items.length === 0) return null
  const run = async (queueId: string, action: () => Promise<void>) => {
    setBusyId(queueId)
    try {
      await action()
      setEditing(null)
    } finally {
      setBusyId(null)
    }
  }
  const meta = busy
    ? translate('Session is busy — new messages wait here')
    : pause !== null
      ? pauseLabel(pause, translate)
      : translate('Waiting to send')
  return (
    <div className="chat-queue" data-chat-queue-count={items.length}>
      <div className="chat-queue-head">
        <span className="chat-queue-title">{translate('Queue')}</span>
        <span className="chat-queue-count">{items.length}</span>
        <span className="chat-queue-meta">{meta}</span>
      </div>
      {pause !== null ? (
        <div className="chat-queue-header">
          <span className="chat-queue-pause">{pauseLabel(pause, translate)}</span>
          <button type="button" onClick={onResume}>{translate('Resume')}</button>
        </div>
      ) : null}
      {items.map((item) => (
        <div className="chat-queue-item" key={item.queueId}>
          <span className="chat-queue-position">{item.position}</span>
          {targetLabel !== undefined && targetLabel !== '' ? (
            <span className="chat-queue-target">→ {targetLabel}</span>
          ) : null}
          {editing === item.queueId ? (
            <input
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void run(item.queueId, () => onEdit(item.queueId, value))
                if (event.key === 'Escape') setEditing(null)
              }}
              aria-label={translate('Queued message')}
            />
          ) : (
            <span className="chat-queue-text">{item.text}</span>
          )}
          <span className="chat-queue-actions">
            {editing === item.queueId ? (
              <>
                <button type="button" onClick={() => void run(item.queueId, () => onEdit(item.queueId, value))} disabled={busyId === item.queueId}>{translate('Save')}</button>
                <button type="button" onClick={() => setEditing(null)}>{translate('Cancel')}</button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => { setEditing(item.queueId); setValue(item.text) }}>{translate('Edit')}</button>
                {busy && canSteer ? (
                  <button
                    type="button"
                    title={translate('Send now, while the agent keeps working')}
                    onClick={() => void run(item.queueId, () => onSteer(item.queueId))}
                    disabled={busyId === item.queueId}
                  >
                    {translate('Steer')}
                  </button>
                ) : null}
                <button
                  type="button"
                  title={busy
                    ? translate('Stop or wait for the current turn to send this now')
                    : translate('Send this message now')}
                  onClick={() => void run(item.queueId, () => onSend(item.queueId))}
                  disabled={busy || busyId === item.queueId}
                >
                  {translate('Send now')}
                </button>
                <button type="button" onClick={() => void run(item.queueId, () => onDelete(item.queueId))} disabled={busyId === item.queueId}>{translate('Delete')}</button>
              </>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}
