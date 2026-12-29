import { useId } from 'react'

import type { ChatSubagentGroupRowData } from '@shared/chat/projection'
import {
  formatCompactTokens,
  groupElapsedMs,
  normalizeSubagentState,
  subagentElapsedMs,
  subagentRoleLabel,
  subagentStateKey,
  summarizeSubagentGroup,
} from '@shared/chat/subagents'
import type { ChatSubagent } from '@shared/client/types/chat'
import { useT } from '@shared/i18n'
import { Button } from '@shared/ui'

import { ChatDisclosure } from '../ChatDisclosure'
import { ChatSpinner } from '../ChatSpinner'
import { useChatDisclosure } from '../chat-disclosure-store'
import { formatChatDuration } from '../format-duration'
import { useNow } from '../use-now'
import { SubagentIcon } from './ChatWorkIcons'

function StateMark({ state }: { state: ChatSubagent['state'] }) {
  const normalized = normalizeSubagentState(state)
  if (normalized === 'working') return <ChatSpinner className="chat-subagent-spinner" />
  return <i className={`chat-work-dot chat-work-dot-${normalized}`} aria-hidden="true" />
}

export function ChatSubagentEntryRow({
  agent,
  onOpen,
}: {
  agent: ChatSubagent
  onOpen: (agentId: string) => void
}) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(`subagent:${agent.id}`)
  const detailId = useId()
  const now = useNow(normalizeSubagentState(agent.state) === 'working')
  const elapsed = subagentElapsedMs(agent, now)
  const role = subagentRoleLabel(agent.agentType)
  const stateText = translate(subagentStateKey(normalizeSubagentState(agent.state)))
  const operation = agent.operation === undefined
    ? ''
    : agent.operation.input !== undefined && agent.operation.input !== ''
      ? `${agent.operation.toolName} · ${agent.operation.input}`
      : agent.operation.toolName
  const detail = operation || agent.lastMessage || agent.prompt || ''
  const meta: string[] = []
  if (elapsed !== null) meta.push(formatChatDuration(elapsed))
  if (typeof agent.totalTokens === 'number' && Number.isFinite(agent.totalTokens)) {
    meta.push(translate('{count} tokens', { count: formatCompactTokens(agent.totalTokens) }))
  }
  return (
    <div
      className={`chat-subagent-row chat-subagent-row-${normalizeSubagentState(agent.state)}`}
      data-chat-subagent-id={agent.id}
      data-chat-subagent-state={agent.state}
    >
      <span className="chat-subagent-row-mark"><StateMark state={agent.state} /></span>
      <span className="chat-subagent-row-body">
        <span className="chat-subagent-row-head">
          <button
            type="button"
            className={`chat-subagent-toggle${open ? ' is-open' : ''}`}
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen(!open)}
          >
            <span className="chat-subagent-row-label">{agent.label}</span>
            {role !== null ? <span className="chat-subagent-row-role">{role}</span> : null}
            <span className="chat-subagent-row-state">{stateText}</span>
            {meta.length > 0 ? <span className="chat-subagent-row-meta">{meta.join(' · ')}</span> : null}
            <span className="chat-disclosure-chevron" aria-hidden="true">›</span>
          </button>
        </span>
        {detail !== '' ? (
          <span className="chat-subagent-row-detail" title={detail}>{detail}</span>
        ) : null}
        <div
          id={detailId}
          className="chat-subagent-inline"
          data-chat-subagent-detail={agent.id}
          hidden={!open}
        >
          {agent.prompt !== undefined && agent.prompt !== '' ? (
            <div className="chat-subagent-inline-line">
              <span className="chat-subagent-inline-key">{translate('Prompt:')}</span>{' '}
              <span>{agent.prompt}</span>
            </div>
          ) : null}
          {operation !== '' ? (
            <div className="chat-subagent-inline-line">
              <span className="chat-subagent-inline-key">{translate('Operation:')}</span>{' '}
              <span>{operation}</span>
            </div>
          ) : null}
          {agent.lastMessage !== undefined && agent.lastMessage !== '' ? (
            <div className="chat-subagent-inline-line chat-subagent-inline-last">
              <span className="chat-subagent-inline-key">{translate('Last:')}</span>{' '}
              <span>{agent.lastMessage}</span>
            </div>
          ) : null}
          {agent.prompt === undefined && operation === '' && agent.lastMessage === undefined ? (
            <div className="chat-subagent-inline-line chat-subagent-inline-last">
              {translate('No subagent details reported.')}
            </div>
          ) : null}
        </div>
      </span>
      <Button
        className="chat-subagent-open"
        size="xs"
        variant="ghost"
        onClick={() => onOpen(agent.id)}
      >
        {translate('Open')}
      </Button>
    </div>
  )
}

function SubagentGroup({
  row,
  onOpenSubagent,
}: {
  row: ChatSubagentGroupRowData
  onOpenSubagent: (agentId: string) => void
}) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(row.id)
  const summary = summarizeSubagentGroup(row.agents)
  const now = useNow(summary.working > 0)
  const elapsed = groupElapsedMs(summary, now)
  const headline = summary.working > 0
    ? translate('Kicked off {count} subagents', { count: summary.total })
    : translate('Ran {count} subagents', { count: summary.total })
  const verdict = summary.working > 0
    ? translate('{count} working', { count: summary.working })
    : summary.settledState !== null
      ? translate(subagentStateKey(summary.settledState))
      : translate('Status unavailable')
  const showAdverse = summary.adverseState !== null
    && summary.adverseCount > 0
    && !(summary.working === 0 && summary.settledState === summary.adverseState)
  const meta: string[] = []
  if (elapsed !== null) meta.push(formatChatDuration(elapsed))
  if (summary.tokens !== null) {
    meta.push(translate('{count} tokens', { count: formatCompactTokens(summary.tokens) }))
  }
  return (
    <div className="chat-subagent-group" data-chat-subagent-group={row.groupId}>
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        className="chat-subagent-group-disclosure"
        summaryClassName="chat-subagent-group-summary"
        chevron="start"
        summary={
          <>
            <span className="chat-subagent-group-mark" aria-hidden="true">
              {summary.working > 0 ? <ChatSpinner /> : <SubagentIcon />}
            </span>
            <span className="chat-subagent-group-headline">{headline}</span>
            <span className={`chat-subagent-group-verdict${summary.settledState === 'failed' ? ' is-failed' : ''}`}>
              {verdict}
              {showAdverse ? ` +${translate('{count} failed', { count: summary.adverseCount })}` : ''}
            </span>
            {meta.length > 0 ? <span className="chat-subagent-group-meta">{meta.join(' · ')}</span> : null}
          </>
        }
      >
        <div className="chat-subagent-group-list">
          {row.agents.map((agent) => (
            <ChatSubagentEntryRow key={agent.id} agent={agent} onOpen={onOpenSubagent} />
          ))}
        </div>
      </ChatDisclosure>
    </div>
  )
}

export function ChatSubagentGroupRow({
  row,
  onOpenSubagent,
}: {
  row: ChatSubagentGroupRowData
  onOpenSubagent: (agentId: string) => void
}) {
  if (row.agents.length === 1) {
    const agent = row.agents[0]!
    return (
      <div className="chat-subagent-group chat-subagent-group-single" data-chat-subagent-group={row.groupId}>
        <ChatSubagentEntryRow agent={agent} onOpen={onOpenSubagent} />
      </div>
    )
  }
  return <SubagentGroup row={row} onOpenSubagent={onOpenSubagent} />
}
