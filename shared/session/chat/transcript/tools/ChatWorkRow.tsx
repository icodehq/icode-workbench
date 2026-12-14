import type { ChatRow } from '@shared/chat/projection'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { ChatReasoningRow } from '../rows/ChatReasoningRow'
import { ChatToolRow } from './ChatToolRow'
import { toolRunSummary } from './tool-category'

/** One collapsible run of consecutive thinking and tool calls, like Orca's work runs. */
export function ChatWorkRow({ row }: { row: Extract<ChatRow, { kind: 'work' }> }) {
  const [open, setOpen] = useChatDisclosure(row.id)
  const tools = row.entries.flatMap((entry) => entry.kind === 'tool' ? [entry.tool] : [])
  const thoughts = row.entries.flatMap((entry) => entry.kind === 'thought' ? [entry.thought] : [])
  const running = tools.some((item) => item.status === 'running')
  const failedCount = tools.filter((item) => item.status === 'failed').length
  const parts: string[] = []
  if (tools.length > 0) parts.push(toolRunSummary(tools, running))
  if (thoughts.length > 0) {
    parts.push(`${String(thoughts.length)} ${thoughts.length === 1 ? 'thought' : 'thoughts'}`)
  }
  const summary = parts.join(' · ')
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className={`chat-work${running ? ' chat-tools-live' : ''}`}
      summaryClassName="chat-tools-summary"
      chevron="start"
      summary={
        <>
          <i className={running ? 'chat-dot-running' : failedCount > 0 ? 'chat-dot-failed' : 'chat-dot-done'} />
          <span className="chat-tools-label">
            {summary}{failedCount > 0 ? ` · ${String(failedCount)} failed` : ''}
          </span>
        </>
      }
    >
      <div className="chat-work-entries">
        {row.entries.map((entry) => (
          entry.kind === 'thought' ? (
            <ChatReasoningRow
              key={`thought:${entry.thought.id}`}
              row={{
                kind: 'reasoning',
                id: entry.thought.id,
                text: entry.thought.text,
                title: entry.thought.title,
                durationMs: entry.thought.durationMs,
              }}
            />
          ) : (
            <ChatToolRow key={`tool:${entry.tool.id}`} item={entry.tool} />
          )
        ))}
      </div>
    </ChatDisclosure>
  )
}
