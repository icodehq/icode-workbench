import { fileChangeLabel } from '@shared/chat/edit-diff'
import type { ChatRow } from '@shared/chat/projection'

import { DiffBlock } from '../tools/DiffBlock'

export function ChatFileRow({ row }: { row: Extract<ChatRow, { kind: 'file' }> }) {
  return (
    <div className="chat-file">
      <div className="chat-file-head">
        {row.changeKind !== undefined ? (
          <span className={`chat-file-kind ${row.changeKind}`}>{fileChangeLabel(row.changeKind)}</span>
        ) : null}
        {row.oldPath !== undefined && row.oldPath !== '' ? (
          <>
            <span className="chat-file-old" title={row.oldPath}>{row.oldPath}</span>
            <span className="chat-file-arrow" aria-hidden="true">→</span>
          </>
        ) : null}
        <span className="chat-file-path" title={row.path}>{row.path}</span>
        <span className="chat-file-stats"><i>+{row.additions}</i> <b>−{row.deletions}</b></span>
      </div>
      {row.diff !== '' ? <DiffBlock value={row.diff} limit={40} /> : null}
    </div>
  )
}
