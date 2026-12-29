import { fileChangeLabel } from '@shared/chat/edit-diff'
import type { ChatRow } from '@shared/chat/projection'
import { useT } from '@shared/i18n'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { DiffBlock } from '../tools/DiffBlock'

export function ChatFileRow({ row }: { row: Extract<ChatRow, { kind: 'file' }> }) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(row.id)
  const header = (
    <>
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
    </>
  )
  if (row.diff === '') {
    return (
      <div className="chat-file">
        <div className="chat-file-head">{header}</div>
      </div>
    )
  }
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className="chat-file"
      summaryClassName="chat-file-head"
      chevron="end"
      summaryAriaLabel={translate('Show diff: {path}', { path: row.path })}
      summary={header}
    >
      <DiffBlock value={row.diff} limit={40} />
    </ChatDisclosure>
  )
}
