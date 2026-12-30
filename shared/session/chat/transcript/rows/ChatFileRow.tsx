import { chatPathAccessibleLabel } from '@shared/chat/file-path'
import { fileChangeLabel } from '@shared/chat/edit-diff'
import type { ChatRow } from '@shared/chat/projection'
import { useT } from '@shared/i18n'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { ChatFilePath } from '../ChatFilePath'
import { DiffBlock } from '../tools/DiffBlock'

export function ChatFileRow({ row }: { row: Extract<ChatRow, { kind: 'file' }> }) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(row.id)
  const oldDisplayPath = row.displayOldPath ?? row.oldPath
  const accessiblePath = chatPathAccessibleLabel(row.displayPath, row.absolutePath)
  const accessibleOldPath = oldDisplayPath === undefined
    ? null
    : chatPathAccessibleLabel(oldDisplayPath, row.absoluteOldPath)
  const header = (
    <>
      {row.changeKind !== undefined ? (
        <span className={`chat-file-kind ${row.changeKind}`}>{fileChangeLabel(row.changeKind)}</span>
      ) : null}
      {row.oldPath !== undefined && row.oldPath !== '' && oldDisplayPath !== undefined ? (
        <>
          <ChatFilePath
            className="chat-file-old"
            displayPath={oldDisplayPath}
            rawPath={row.oldPath}
            absolutePath={row.absoluteOldPath}
            outsideWorkspace={row.oldPathOutsideWorkspace === true}
            old
          />
          <span className="chat-file-arrow" aria-hidden="true">→</span>
        </>
      ) : null}
      <ChatFilePath
        className="chat-file-path"
        displayPath={row.displayPath}
        rawPath={row.path}
        absolutePath={row.absolutePath}
        outsideWorkspace={row.outsideWorkspace === true}
      />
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
  const accessibleLabel = accessibleOldPath === null
    ? accessiblePath
    : `${accessibleOldPath} → ${accessiblePath}`
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className="chat-file"
      summaryClassName="chat-file-head"
      chevron="end"
      summaryAriaLabel={translate('Show diff: {path}', { path: accessibleLabel })}
      summary={header}
    >
      <DiffBlock value={row.diff} limit={40} />
    </ChatDisclosure>
  )
}
