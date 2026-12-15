import { Fragment, useMemo } from 'react'

import type { ChatSubagent } from '@shared/client/types/chat'
import {
  disambiguateSubagentLabels,
  formatCompactTokens,
  normalizeSubagentState,
  subagentElapsedMs,
  subagentRoleLabel,
  subagentStateKey,
} from '@shared/chat/subagents'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'

import { ChatSpinner } from '../ChatSpinner'
import { formatChatDuration } from '../format-duration'
import { useNow } from '../use-now'
import { BackIcon } from './ChatWorkIcons'

export interface ChatSubagentStatusBarProps {
  agent: ChatSubagent | null
  agentId: string
  /** Root-to-current subagent chain when the parent snapshots are known. */
  breadcrumb: ChatSubagent[]
  agents: ChatSubagent[]
  canStop: boolean
  stopping: boolean
  translate: SessionTranslate
  onBack: () => void
  onOpenMain: () => void
  onOpenAgent: (agentId: string) => void
  onStop: () => void
}

export function ChatSubagentStatusBar({
  agent,
  agentId,
  breadcrumb,
  agents,
  canStop,
  stopping,
  translate,
  onBack,
  onOpenMain,
  onOpenAgent,
  onStop,
}: ChatSubagentStatusBarProps) {
  const normalizedState = agent === null ? null : normalizeSubagentState(agent.state)
  const working = normalizedState === 'working'
  const now = useNow(working)
  const elapsed = agent === null ? null : subagentElapsedMs(agent, now)
  const role = subagentRoleLabel(agent?.agentType)
  const current = breadcrumb.at(-1) ?? null
  const ancestors = current === null ? [] : breadcrumb.slice(0, -1)
  const currentLabel = current?.label ?? agent?.label ?? agentId
  const options = useMemo(() => {
    const list = disambiguateSubagentLabels(agents).map((entry) => ({
      id: entry.id,
      label: entry.label,
    }))
    if (!list.some((entry) => entry.id === agentId)) {
      list.push({ id: agentId, label: agent?.label ?? agentId })
    }
    return list
  }, [agents, agentId, agent?.label])
  const meta: string[] = []
  if (elapsed !== null) meta.push(formatChatDuration(elapsed))
  if (agent !== null && typeof agent.totalTokens === 'number' && Number.isFinite(agent.totalTokens)) {
    meta.push(translate('{count} tokens', { count: formatCompactTokens(agent.totalTokens) }))
  }
  return (
    <div className="chat-subagent-bar" data-chat-subagent-bar={agentId}>
      <div className="chat-subagent-bar-nav">
        <button
          type="button"
          className="chat-subagent-back"
          aria-label={translate('Back')}
          title={translate('Back')}
          onClick={onBack}
        >
          <BackIcon />
          <span>{translate('Back')}</span>
        </button>
        <nav className="chat-subagent-breadcrumb" aria-label={translate('Subagent')}>
          <button type="button" onClick={onOpenMain}>{translate('Main agent')}</button>
          {ancestors.map((entry) => (
            <Fragment key={entry.id}>
              <span className="chat-subagent-crumb-sep" aria-hidden="true">/</span>
              <button type="button" onClick={() => onOpenAgent(entry.id)}>{entry.label}</button>
            </Fragment>
          ))}
          <span className="chat-subagent-crumb-sep" aria-hidden="true">/</span>
          <span className="chat-subagent-crumb-current" aria-current="page">{currentLabel}</span>
        </nav>
        <select
          className="chat-subagent-switcher"
          aria-label={translate('Switch subagent')}
          value={agentId}
          onChange={(event) => {
            const value = event.target.value
            if (value === '') onOpenMain()
            else onOpenAgent(value)
          }}
        >
          <option value="">{translate('Main agent')}</option>
          {options.map((entry) => (
            <option key={entry.id} value={entry.id}>{entry.label}</option>
          ))}
        </select>
      </div>
      <div className="chat-subagent-bar-status">
        <span className="chat-subagent-bar-mark" aria-hidden="true">
          {working
            ? <ChatSpinner />
            : <i className={`chat-work-dot chat-work-dot-${normalizedState ?? 'unverifiable'}`} />}
        </span>
        <span className="chat-subagent-bar-label">{agent?.label ?? currentLabel}</span>
        {role !== null ? <span className="chat-subagent-bar-role">{role}</span> : null}
        <span className="chat-subagent-bar-state">
          {agent === null
            ? translate('Status unavailable')
            : translate(subagentStateKey(normalizedState ?? 'unverifiable'))}
        </span>
        {meta.length > 0 ? <span className="chat-subagent-bar-meta">{meta.join(' · ')}</span> : null}
        {canStop ? (
          <Button
            className="chat-subagent-stop"
            size="xs"
            variant="secondary"
            tone="danger"
            loading={stopping}
            disabled={stopping}
            onClick={onStop}
          >
            {stopping ? translate('Stopping…') : translate('Stop')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
