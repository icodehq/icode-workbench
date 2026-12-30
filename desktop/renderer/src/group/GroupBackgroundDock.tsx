import { useMemo } from 'react'

import type { ChatBackgroundTask } from '@shared/client/types/chat'
import type { BotGroup } from '@shared/client/types/group'
import { stopTaskKey } from '@shared/chat/subagents'
import { seatViewFor, type GroupSeatCollection } from '@shared/group/group-view-model'
import { ChatBackgroundTasksDock } from '@shared/session/chat/work/ChatBackgroundTasksDock'
import { useT } from '../i18n'

export interface GroupBackgroundDockProps {
  group: BotGroup
  seats: GroupSeatCollection | undefined
  onOpenSubagent?: (memberId: string, agentId: string) => void
}

function namespaceTask(memberId: string, task: ChatBackgroundTask): ChatBackgroundTask {
  const prefix = `${memberId}::`
  return {
    ...task,
    id: `${prefix}${task.id}`,
    ...(task.taskId === undefined ? {} : { taskId: `${prefix}${task.taskId}` }),
    ...(task.runId === undefined ? {} : { runId: `${prefix}${task.runId}` }),
    ...(task.agentId === undefined ? {} : { agentId: `${prefix}${task.agentId}` }),
  }
}

export function GroupBackgroundDock({ group, seats, onOpenSubagent }: GroupBackgroundDockProps) {
  const t = useT()
  const merged = useMemo(() => {
    const tasks: ChatBackgroundTask[] = []
    const owners = new Map<string, { memberId: string; memberName: string; taskKey: string; agentId?: string }>()
    const stoppingKeys = new Set<string>()
    let supportsStop = false
    let stoppingAll = false
    let stopError: string | null = null
    const stops: Array<() => void> = []
    for (const member of group.members) {
      const seat = seatViewFor(seats, member.id)
      const controller = seat?.controller
      if (seat === undefined || controller === undefined) continue
      const dockTasks = seat.viewModel?.work.dockTasks ?? []
      if (seat.state?.supportsTaskStop === true && dockTasks.some((task) => task.state === 'working' ||
        task.state === 'monitoring' || task.state === 'waiting' || task.state === 'blocked')) {
        supportsStop = true
      }
      for (const original of dockTasks) {
        const namespaced = namespaceTask(member.id, original)
        const key = stopTaskKey(namespaced)
        tasks.push(namespaced)
        owners.set(key, {
          memberId: member.id,
          memberName: member.name,
          taskKey: stopTaskKey(original),
          ...(original.agentId === undefined ? {} : { agentId: original.agentId }),
        })
        if (controller.taskStop.stoppingKeys.has(stopTaskKey(original))) {
          stoppingKeys.add(key)
        }
      }
      if (controller.taskStop.stoppingAll) stoppingAll = true
      if (stopError === null && controller.taskStop.error !== null) {
        stopError = controller.taskStop.error
      }
      if (dockTasks.length > 0) {
        stops.push(() => { controller.stopAllTasks() })
      }
    }
    return { tasks, owners, stoppingKeys, supportsStop, stoppingAll, stopError, stops }
  }, [group.members, seats])
  if (merged.tasks.length === 0) return null
  return (
    <ChatBackgroundTasksDock
      tasks={merged.tasks}
      supportsTaskStop={merged.supportsStop}
      stoppingKeys={merged.stoppingKeys}
      stoppingAll={merged.stoppingAll}
      stopError={merged.stopError}
      translate={t}
      onDismissError={() => {
        for (const member of group.members) {
          seatViewFor(seats, member.id)?.controller?.taskStop.dismissError()
        }
      }}
      onStopTask={(key) => {
        const owner = merged.owners.get(key)
        if (owner === undefined) return
        seatViewFor(seats, owner.memberId)?.controller?.stopTask(owner.taskKey)
      }}
      onStopAll={() => {
        for (const stop of merged.stops) stop()
      }}
      onOpenSubagent={(namespacedAgentId) => {
        const split = namespacedAgentId.indexOf('::')
        if (split < 0 || onOpenSubagent === undefined) return
        const memberId = namespacedAgentId.slice(0, split)
        const agentId = namespacedAgentId.slice(split + 2)
        onOpenSubagent(memberId, agentId)
      }}
      taskOwner={(task) => {
        const split = task.id.indexOf('::')
        if (split < 0) return null
        const memberId = task.id.slice(0, split)
        return group.members.find((member) => member.id === memberId)?.name ?? null
      }}
    />
  )
}
