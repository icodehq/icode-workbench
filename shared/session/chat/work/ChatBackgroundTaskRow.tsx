import type { ChatBackgroundTaskRowData } from '@shared/chat/projection'
import {
  backgroundTaskElapsedMs,
  formatBackgroundTaskStatus,
  isTaskActive,
} from '@shared/chat/subagents'
import { useT } from '@shared/i18n'

import { formatChatDuration } from '../format-duration'
import { useNow } from '../use-now'
import { BackgroundTaskIcon } from './ChatWorkIcons'

export function ChatBackgroundTaskRow({ row }: { row: ChatBackgroundTaskRowData }) {
  const translate = useT()
  const active = isTaskActive(row.task)
  const now = useNow(active)
  const elapsed = backgroundTaskElapsedMs(row.task, now)
  const status = formatBackgroundTaskStatus(row.task, translate)
  const label = row.task.label || row.task.description || translate('Background task')
  return (
    <div
      className={`chat-task-row${active ? ' is-active' : ''}`}
      data-chat-task-id={row.task.id}
      data-chat-task-state={row.task.state}
    >
      <span className="chat-task-row-icon" aria-hidden="true">
        <BackgroundTaskIcon kind={row.task.kind} />
      </span>
      <span className="chat-task-row-body">
        <span className="chat-task-row-head">
          <span className="chat-task-row-label" title={label}>{label}</span>
          <span className={`chat-task-row-status chat-task-row-status-${row.task.state}`}>{status}</span>
        </span>
        {row.task.summary !== undefined && row.task.summary !== '' ? (
          <span className="chat-task-row-summary" title={row.task.summary}>{row.task.summary}</span>
        ) : null}
        {row.task.error !== undefined && row.task.error !== '' && row.task.state !== 'blocked' ? (
          <span className="chat-task-row-error">{row.task.error}</span>
        ) : null}
        {row.task.outputFile !== undefined && row.task.outputFile !== '' ? (
          <span className="chat-task-row-output" title={row.task.outputFile}>{row.task.outputFile}</span>
        ) : null}
      </span>
      {elapsed !== null ? <span className="chat-task-row-elapsed">{formatChatDuration(elapsed)}</span> : null}
    </div>
  )
}
