import { useState } from 'react'

import { chatPathAccessibleLabel } from '@shared/chat/file-path'
import { fileChangeLabel } from '@shared/chat/edit-diff'
import type { ChatFileDiff, ChatTurnDiffRowData } from '@shared/chat/projection'
import { useT } from '@shared/i18n'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { ChatFilePath } from '../ChatFilePath'
import { DiffBlock } from '../tools/DiffBlock'

const VISIBLE_FILE_LIMIT = 5

function DiffStats({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="chat-diff-stats">
      <i>+{additions}</i> <b>−{deletions}</b>
    </span>
  )
}

function TurnDiffFileRow({ rowId, file }: { rowId: string; file: ChatFileDiff }) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(`turn-diff:${rowId}:${file.id}`)
  const oldDisplayPath = file.displayOldPath ?? file.oldPath
  const accessiblePath = chatPathAccessibleLabel(file.displayPath, file.absolutePath)
  const accessibleOldPath = oldDisplayPath === undefined
    ? null
    : chatPathAccessibleLabel(oldDisplayPath, file.absoluteOldPath)
  const accessibleLabel = accessibleOldPath === null
    ? accessiblePath
    : `${accessibleOldPath} → ${accessiblePath}`
  return (
    <div className="chat-turn-diff-file" data-turn-diff-path={file.path}>
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        className="chat-turn-diff-file-disclosure"
        summaryClassName="chat-turn-diff-row"
        chevron="end"
        summaryAriaLabel={translate('Show diff: {path}', { path: accessibleLabel })}
        summary={(
          <>
            <span className="file-verb">{fileChangeLabel(file.changeKind)}</span>
            {file.oldPath !== undefined && file.oldPath !== '' && oldDisplayPath !== undefined ? (
              <>
                <ChatFilePath
                  className="chat-file-old"
                  displayPath={oldDisplayPath}
                  rawPath={file.oldPath}
                  absolutePath={file.absoluteOldPath}
                  outsideWorkspace={file.oldPathOutsideWorkspace === true}
                  old
                />
                <span className="chat-file-arrow" aria-hidden="true">→</span>
              </>
            ) : null}
            <ChatFilePath
              className="file-path"
              displayPath={file.displayPath}
              rawPath={file.path}
              absolutePath={file.absolutePath}
              outsideWorkspace={file.outsideWorkspace === true}
            />
            <DiffStats additions={file.additions} deletions={file.deletions} />
          </>
        )}
      >
        {file.diff !== '' ? (
          <div className="chat-turn-diff-body">
            <DiffBlock value={file.diff} limit={40} />
          </div>
        ) : null}
      </ChatDisclosure>
    </div>
  )
}

export function ChatTurnDiffRow({ row }: { row: ChatTurnDiffRowData }) {
  const translate = useT()
  const [showAll, setShowAll] = useState(false)
  const files = showAll ? row.files : row.files.slice(0, VISIBLE_FILE_LIMIT)
  const hiddenCount = Math.max(0, row.files.length - files.length)
  const countLabel = row.files.length === 1
    ? translate('{count} changed file', { count: row.files.length })
    : translate('{count} changed files', { count: row.files.length })
  return (
    <div className="chat-turn-diff" data-chat-turn-diff={row.id}>
      <div className="chat-turn-diff-head">
        <span className="chat-turn-diff-count">{countLabel}</span>
        <DiffStats additions={row.additions} deletions={row.deletions} />
      </div>
      <div className="chat-turn-diff-files">
        {files.map((file) => (
          <TurnDiffFileRow key={file.id} rowId={row.id} file={file} />
        ))}
      </div>
      {row.files.length > VISIBLE_FILE_LIMIT ? (
        <button
          type="button"
          className="chat-turn-diff-more"
          onClick={() => setShowAll((value) => !value)}
        >
          {showAll
            ? translate('Show less')
            : translate('Show {count} more', { count: hiddenCount })}
        </button>
      ) : null}
    </div>
  )
}
