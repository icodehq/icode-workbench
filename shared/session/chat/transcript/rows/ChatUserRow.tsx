import type { ChatRow } from '@shared/chat/projection'

export function ChatUserRow({ row }: { row: Extract<ChatRow, { kind: 'user' }> }) {
  return (
    <div className={`chat-row chat-user ${row.pending ? 'chat-pending' : ''}`}>
      {row.attachments !== undefined && row.attachments.length > 0 ? (
        <div className="chat-row-attachments">
          {row.attachments.map((name) => <span key={name} className="chat-row-attachment">{name}</span>)}
        </div>
      ) : null}
      <div>{row.text}</div>
    </div>
  )
}
