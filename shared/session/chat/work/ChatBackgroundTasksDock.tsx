import { useEffect, useMemo, useRef, useState } from 'react'

import type { ChatBackgroundTask } from '@shared/client/types/chat'
import {
  backgroundTaskElapsedMs,
  backgroundTaskStateKey,
  isTaskActive,
  stopTaskKey,
} from '@shared/chat/subagents'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'

import { formatChatDuration } from '../format-duration'
import { useNow } from '../use-now'
import { BackgroundTaskIcon } from './ChatWorkIcons'

export interface ChatBackgroundTasksDockProps {
  tasks: ChatBackgroundTask[]
  supportsTaskStop: boolean
  stoppingKeys: ReadonlySet<string>
  stoppingAll: boolean
  stopError: string | null
  translate: SessionTranslate
  onDismissError: () => void
  onStopTask: (taskId: string) => void
  onStopAll: () => void
  onOpenSubagent: (agentId: string) => void
  /** Optional member attribution for aggregated Group docks. */
  taskOwner?: (task: ChatBackgroundTask) => string | null
}

function TaskDockRow({
  task,
  now,
  supportsTaskStop,
  stopping,
  translate,
  onStopTask,
  onOpenSubagent,
  ownerLabel,
}: {
  task: ChatBackgroundTask
  now: number
  supportsTaskStop: boolean
  stopping: boolean
  translate: SessionTranslate
  onStopTask: (taskId: string) => void
  onOpenSubagent: (agentId: string) => void
  ownerLabel?: string | null
}) {
  const active = isTaskActive(task)
  const elapsed = backgroundTaskElapsedMs(task, now)
  const label = task.label || task.description || translate('Background task')
  const status = translate(backgroundTaskStateKey(task.state))
  const detail = task.summary || task.description || ''
  const taskKey = stopTaskKey(task)
  return (
    <div
      className={`chat-task-dock-row${active ? ' is-active' : ''}`}
      data-chat-task-id={task.id}
      data-chat-task-state={task.state}
    >
      <span className="chat-task-dock-row-icon" aria-hidden="true">
        <BackgroundTaskIcon kind={task.kind} />
      </span>
      <span className="chat-task-dock-row-body">
        <span className="chat-task-dock-row-head">
          <span className="chat-task-dock-row-label" title={label}>{label}</span>
          {ownerLabel !== undefined && ownerLabel !== null && ownerLabel !== '' ? (
            <span className="chat-task-dock-row-owner">{ownerLabel}</span>
          ) : null}
          <span className={`chat-task-dock-row-state chat-task-dock-row-state-${task.state}`}>{status}</span>
        </span>
        {detail !== '' && detail !== label ? (
          <span className="chat-task-dock-row-summary" title={detail}>{detail}</span>
        ) : null}
      </span>
      {elapsed !== null ? (
        <span className="chat-task-dock-row-elapsed">{formatChatDuration(elapsed)}</span>
      ) : null}
      {task.agentId !== undefined && task.agentId !== '' ? (
        <Button
          className="chat-task-dock-action"
          size="xs"
          variant="ghost"
          onClick={() => onOpenSubagent(task.agentId!)}
        >
          {translate('Open')}
        </Button>
      ) : null}
      {active && supportsTaskStop ? (
        <Button
          className="chat-task-dock-action"
          size="xs"
          variant="ghost"
          tone="danger"
          loading={stopping}
          disabled={stopping}
          onClick={() => onStopTask(taskKey)}
        >
          {stopping ? translate('Stopping…') : translate('Stop')}
        </Button>
      ) : null}
    </div>
  )
}

export function ChatBackgroundTasksDock({
  tasks,
  supportsTaskStop,
  stoppingKeys,
  stoppingAll,
  stopError,
  translate,
  onDismissError,
  onStopTask,
  onStopAll,
  onOpenSubagent,
  taskOwner,
}: ChatBackgroundTasksDockProps) {
  const active = useMemo(() => (
    tasks
      .filter(isTaskActive)
      .slice()
      .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
  ), [tasks])
  const done = useMemo(() => (
    tasks
      .filter((task) => !isTaskActive(task))
      .slice()
      .sort((a, b) => (b.settledAt ?? b.startedAt ?? 0) - (a.settledAt ?? a.startedAt ?? 0))
  ), [tasks])
  const [open, setOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const previousActiveCount = useRef(active.length)
  const now = useNow(open && active.length > 0)
  // A settled run starts folded; the roster stays visible until a new run starts.
  useEffect(() => {
    const previous = previousActiveCount.current
    previousActiveCount.current = active.length
    if (active.length === 0 || previous === 0) setOpen(false)
  }, [active.length])
  if (active.length === 0 && done.length === 0) return null
  const summaryParts: string[] = []
  if (active.length > 0) summaryParts.push(translate('{count} running', { count: active.length }))
  if (done.length > 0) summaryParts.push(translate('{count} done', { count: done.length }))
  const summary = summaryParts.join(' · ')
  const rows = [...active, ...done]
  return (
    <div
      className="chat-task-dock"
      data-chat-task-dock=""
      data-open={open ? 'true' : 'false'}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        toggleRef.current?.focus()
      }}
    >
      <div className="chat-task-dock-head">
        <button
          ref={toggleRef}
          type="button"
          className="chat-task-dock-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="chat-task-dock-mark" aria-hidden="true">
            <BackgroundTaskIcon kind={active[0]?.kind ?? done[0]?.kind ?? 'unknown'} />
          </span>
          <span className="chat-task-dock-title">{translate('Background tasks')}</span>
          <span className="chat-task-dock-count">{summary}</span>
          <span className="chat-task-dock-chevron" aria-hidden="true">▸</span>
        </button>
        {supportsTaskStop && active.length > 0 ? (
          <Button
            className="chat-task-dock-stop-all"
            size="xs"
            variant="ghost"
            tone="danger"
            loading={stoppingAll}
            disabled={stoppingAll}
            onClick={onStopAll}
          >
            {stoppingAll ? translate('Stopping…') : translate('Stop all')}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="chat-task-dock-list">
          {rows.map((task) => (
            <TaskDockRow
              key={task.id}
              task={task}
              now={now}
              supportsTaskStop={supportsTaskStop}
              stopping={stoppingKeys.has(stopTaskKey(task))}
              translate={translate}
              onStopTask={onStopTask}
              onOpenSubagent={onOpenSubagent}
              ownerLabel={taskOwner?.(task) ?? null}
            />
          ))}
        </div>
      ) : null}
      {stopError !== null ? (
        <div className="chat-task-dock-error" role="alert">
          <span>{stopError}</span>
          <Button size="xs" variant="ghost" onClick={onDismissError}>{translate('Dismiss')}</Button>
        </div>
      ) : null}
    </div>
  )
}
