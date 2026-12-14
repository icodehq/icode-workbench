import { useState } from 'react'

import type { ChatToolRow as ChatToolItem } from '@shared/chat/projection'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { ChatToolRow } from './ChatToolRow'
import { toolRunSummary } from './tool-category'

const TOOL_RUN_WINDOW = 30

export function ChatToolsRow({ items, disclosureKey }: { items: ChatToolItem[]; disclosureKey: string }) {
  const [showAll, setShowAll] = useState(false)
  const [open, setOpen] = useChatDisclosure(disclosureKey)
  const running = items.some((item) => item.status === 'running')
  const failedCount = items.filter((item) => item.status === 'failed').length
  const hiddenCount = showAll ? 0 : Math.max(0, items.length - TOOL_RUN_WINDOW)
  const visible = hiddenCount > 0 ? items.slice(hiddenCount) : items
  const summary = toolRunSummary(items, running)
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className={`chat-tools${running ? ' chat-tools-live' : ''}`}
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
      <div>
        {hiddenCount > 0 ? (
          <button type="button" className="chat-tools-more" onClick={() => setShowAll(true)}>
            Show {hiddenCount} earlier {hiddenCount === 1 ? 'call' : 'calls'}
          </button>
        ) : null}
        {visible.map((item) => <ChatToolRow key={item.id} item={item} />)}
      </div>
    </ChatDisclosure>
  )
}
