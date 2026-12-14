import { useState } from 'react'

import type { ChatQueueItem } from '@shared/client/types/chat'

export function ChatQueueCards({
  items,
  canSteer,
  onEdit,
  onDelete,
  onSteer,
}: {
  items: ChatQueueItem[]
  canSteer: boolean
  onEdit: (queueId: string, text: string) => Promise<void>
  onDelete: (queueId: string) => Promise<void>
  onSteer: (queueId: string) => Promise<void>
}) {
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
  return (
    <div className="chat-queue">
      {items.map((item) => (
        <div className="chat-queue-item" key={item.queueId}>
          <span className="chat-queue-position">{item.position}</span>
          {editing === item.queueId ? (
            <input
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void run(item.queueId, () => onEdit(item.queueId, value))
                if (event.key === 'Escape') setEditing(null)
              }}
              aria-label="Queued message"
            />
          ) : (
            <span className="chat-queue-text">{item.text}</span>
          )}
          <span className="chat-queue-actions">
            {editing === item.queueId ? (
              <>
                <button type="button" onClick={() => void run(item.queueId, () => onEdit(item.queueId, value))} disabled={busyId === item.queueId}>Save</button>
                <button type="button" onClick={() => setEditing(null)}>Cancel</button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => { setEditing(item.queueId); setValue(item.text) }}>Edit</button>
                {canSteer ? <button type="button" onClick={() => void run(item.queueId, () => onSteer(item.queueId))} disabled={busyId === item.queueId}>Steer</button> : null}
                <button type="button" onClick={() => void run(item.queueId, () => onDelete(item.queueId))} disabled={busyId === item.queueId}>Delete</button>
              </>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}
