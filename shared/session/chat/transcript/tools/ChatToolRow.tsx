import type { ChatToolRow as ChatToolItem } from '@shared/chat/projection'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { DiffBlock } from './DiffBlock'
import { ToolIcon } from './ToolIcon'
import { ToolOutput } from './ToolOutput'
import { toolCategory, toolVerb } from './tool-category'

export function ChatToolRow({ item }: { item: ChatToolItem }) {
  const [open, setOpen] = useChatDisclosure(`tool:${item.id}`)
  const category = toolCategory(item.name)
  const target = item.title.trim()
  const label = target !== ''
    ? toolVerb(category, item.status)
    : item.name !== 'Tool' ? item.name : 'Tool call'
  const hasDetail = item.diff !== '' || item.output !== ''
  const summary = (
    <>
      <ToolIcon category={category} />
      <span className="chat-tool-label">
        <span className="chat-tool-verb">{label}</span>
        {target !== '' ? <span className="chat-tool-target" title={target}>{target}</span> : null}
      </span>
      {item.status === 'failed' ? <span className="chat-tool-state failed">failed</span> : null}
    </>
  )
  if (!hasDetail) {
    return <div className="chat-tool chat-tool-static">{summary}</div>
  }
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className="chat-tool"
      summaryClassName="chat-tool-summary"
      chevron="end"
      summary={summary}
    >
      {item.diff ? <DiffBlock value={item.diff} /> : null}
      {item.output ? <ToolOutput text={item.output} /> : null}
    </ChatDisclosure>
  )
}
