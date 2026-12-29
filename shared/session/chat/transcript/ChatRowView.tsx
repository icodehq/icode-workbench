import { memo } from 'react'

import type { ChatLiveLine, ChatRow } from '@shared/chat/projection'
import type { SessionTranslate } from '@shared/session/session-status'

import { ChatAssistantRow } from './rows/ChatAssistantRow'
import { ChatCompactionRow } from './rows/ChatCompactionRow'
import { ChatFileRow } from './rows/ChatFileRow'
import { ChatNoticeRow } from './rows/ChatNoticeRow'
import { ChatReasoningRow } from './rows/ChatReasoningRow'
import { ChatTurnDiffRow } from './rows/ChatTurnDiffRow'
import { ChatTurnFoldRow } from './rows/ChatTurnFoldRow'
import { ChatTurnStatusRow } from './rows/ChatTurnStatusRow'
import { ChatUserRow } from './rows/ChatUserRow'
import { ChatToolsRow } from './tools/ChatToolsRow'
import { ChatWorkRow } from './tools/ChatWorkRow'
import { ChatBackgroundTaskRow } from '../work/ChatBackgroundTaskRow'
import { ChatSubagentGroupRow } from '../work/ChatSubagentGroupRow'
import { ChatWorkerReportRow } from './rows/ChatWorkerReportRow'

const noopOpenSubagent = (): void => undefined

/**
 * The projection rebuilds every row object on each store update (including
 * streamed text deltas). Compare plain row data so unchanged rows stay memoized
 * instead of re-rendering the whole transcript on every token.
 */
function plainValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!plainValuesEqual(left[index], right[index])) return false
    }
    return true
  }
  if (Array.isArray(right)) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  if (leftKeys.length !== Object.keys(rightRecord).length) return false
  for (const key of leftKeys) {
    if (!Object.hasOwn(rightRecord, key)) return false
    if (!plainValuesEqual(leftRecord[key], rightRecord[key])) return false
  }
  return true
}

/** True when two projected rows carry the same display data. */
export function chatRowsEqual(left: ChatRow, right: ChatRow): boolean {
  return plainValuesEqual(left, right)
}

export interface ChatRowViewProps {
  row: ChatRow
  attachmentPreviewPath: (attachmentId: string) => string
  translate: SessionTranslate
  onOpenSubagent?: (agentId: string) => void
  liveLine?: ChatLiveLine | null
  onStopTurn?: () => void
  supportsTaskStop?: boolean
  stoppingKeys?: ReadonlySet<string>
  onStopTask?: (taskId: string) => void
}

function areRowPropsEqual(previous: ChatRowViewProps, next: ChatRowViewProps): boolean {
  return previous.attachmentPreviewPath === next.attachmentPreviewPath
    && previous.onOpenSubagent === next.onOpenSubagent
    && previous.translate === next.translate
    && previous.liveLine === next.liveLine
    && previous.onStopTurn === next.onStopTurn
    && previous.supportsTaskStop === next.supportsTaskStop
    && previous.stoppingKeys === next.stoppingKeys
    && previous.onStopTask === next.onStopTask
    && chatRowsEqual(previous.row, next.row)
}

export const ChatRowView = memo(function ChatRowView({
  row,
  attachmentPreviewPath,
  translate,
  onOpenSubagent,
  liveLine = null,
  onStopTurn,
  supportsTaskStop = false,
  stoppingKeys,
  onStopTask,
}: ChatRowViewProps) {
  if (row.kind === 'user') {
    return <ChatUserRow row={row} attachmentPreviewPath={attachmentPreviewPath} />
  }
  if (row.kind === 'assistant') return <ChatAssistantRow row={row} />
  if (row.kind === 'reasoning') return <ChatReasoningRow row={row} />
  if (row.kind === 'tools') {
    return <ChatToolsRow items={row.items} disclosureKey={row.id} />
  }
  if (row.kind === 'work') return <ChatWorkRow row={row} />
  if (row.kind === 'turn-status') {
    return (
      <ChatTurnStatusRow
        row={row}
        liveLine={liveLine}
        translate={translate}
        {...(onStopTurn === undefined ? {} : { onStop: onStopTurn })}
      />
    )
  }
  if (row.kind === 'turn-fold') return <ChatTurnFoldRow row={row} />
  if (row.kind === 'turn-diff') return <ChatTurnDiffRow row={row} />
  if (row.kind === 'compaction') return <ChatCompactionRow row={row} />
  if (row.kind === 'background-task') {
    return (
      <ChatBackgroundTaskRow
        row={row}
        supportsTaskStop={supportsTaskStop}
        stopping={stoppingKeys?.has(row.task.taskId ?? row.task.id) === true}
        {...(onStopTask === undefined ? {} : { onStopTask })}
      />
    )
  }
  if (row.kind === 'worker-report') return <ChatWorkerReportRow row={row} />
  if (row.kind === 'subagent-group') {
    return (
      <ChatSubagentGroupRow
        row={row}
        onOpenSubagent={onOpenSubagent ?? noopOpenSubagent}
      />
    )
  }
  if (row.kind === 'file') return <ChatFileRow row={row} />
  if (row.kind === 'plan' || row.kind === 'notice' || row.kind === 'receipt') {
    return <ChatNoticeRow row={row} />
  }
  return null
}, areRowPropsEqual)
