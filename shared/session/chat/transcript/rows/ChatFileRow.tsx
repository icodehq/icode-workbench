import type { ChatRow } from '@shared/chat/projection'

import { DiffBlock } from '../tools/DiffBlock'

export function ChatFileRow({ row }: { row: Extract<ChatRow, { kind: 'file' }> }) {
  return (
    <div className="chat-file">
      <div className="chat-file-head">
        <span>{row.path}</span>
        <span className="chat-file-stats"><i>+{row.additions}</i> <b>−{row.deletions}</b></span>
      </div>
      {row.diff !== '' ? <DiffBlock value={row.diff} limit={40} /> : null}
    </div>
  )
}
