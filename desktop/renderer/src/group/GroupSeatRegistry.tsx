import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useChatController, type ChatController } from '@shared/chat/use-chat-controller'
import type { BotGroupMember } from '@shared/client/types/group'
import type { GroupSeatView } from '@shared/group/group-view-model'

export interface GroupSeatRecord extends GroupSeatView {
  memberId: string
  hostId: string
  sessionId: string
  controller: ChatController
}

export interface GroupSeatRegistry {
  seats: ReadonlyMap<string, GroupSeatRecord>
  report: (memberId: string, record: GroupSeatRecord | null) => void
}

/** Register the shared Chat controller for each active member seat. */
export function useGroupSeatRegistry(): GroupSeatRegistry {
  const [seats, setSeats] = useState<ReadonlyMap<string, GroupSeatRecord>>(() => new Map())
  const pendingRef = useRef(new Map<string, GroupSeatRecord | null>())
  const scheduledRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pendingRef.current.clear()
    }
  }, [])
  const report = useCallback((memberId: string, record: GroupSeatRecord | null) => {
    pendingRef.current.set(memberId, record)
    if (scheduledRef.current) return
    scheduledRef.current = true
    queueMicrotask(() => {
      scheduledRef.current = false
      if (!mountedRef.current || pendingRef.current.size === 0) return
      const batch = [...pendingRef.current.entries()]
      pendingRef.current.clear()
      setSeats((current) => {
        let next: Map<string, GroupSeatRecord> | null = null
        for (const [id, value] of batch) {
          if (value === null) {
            if (!current.has(id)) continue
            next ??= new Map(current)
            next.delete(id)
          } else {
            if (current.get(id) === value) continue
            next ??= new Map(current)
            next.set(id, value)
          }
        }
        return next ?? current
      })
    })
  }, [])
  return { seats, report }
}

interface BridgeProps {
  member: BotGroupMember
  visible: boolean
  workspaceRoot?: string
  report: (memberId: string, record: GroupSeatRecord | null) => void
}

function GroupSeatBridge({ member, visible, workspaceRoot, report }: BridgeProps) {
  const hostId = member.botHostId
  const sessionId = member.sessionId ?? ''
  const controller = useChatController({
    hostId,
    sessionId,
    visible,
    ...(workspaceRoot === undefined || workspaceRoot === '' ? {} : { workspaceRoot }),
  })
  const { state, viewModel, session, harness, snapshotSession } = controller
  const subagentSignature = [
    controller.openAgentId ?? '',
    controller.openAgentRecord?.id ?? '',
    controller.openAgentRecord?.state ?? '',
    controller.openAgentChain.map((agent) => agent.id).join(','),
    controller.openAgentCanStop ? '1' : '0',
    controller.openAgentStopping ? '1' : '0',
  ].join('|')
  const taskStopSignature = [
    [...controller.taskStop.stoppingKeys].join(','),
    controller.taskStop.stoppingAll ? '1' : '0',
    controller.taskStop.error ?? '',
  ].join('|')
  useEffect(() => {
    if (sessionId === '') return
    const record: GroupSeatRecord = {
      memberId: member.id,
      hostId,
      sessionId,
      controller,
      state,
      viewModel,
      session,
      harness,
    }
    report(member.id, record)
    // Re-report when transcript state or the controller's subagent/task-stop
    // view changes; the controller object itself is recreated every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    member.id,
    hostId,
    sessionId,
    state,
    viewModel,
    session,
    harness,
    snapshotSession,
    subagentSignature,
    taskStopSignature,
    report,
  ])
  useEffect(() => () => {
    if (sessionId !== '') report(member.id, null)
  }, [member.id, sessionId, report])
  return null
}

/** Mounts one shared Chat controller per active member seat, never more. */
export function GroupSeatBridges({
  members,
  visible,
  workspaceRoot,
  report,
}: {
  members: readonly BotGroupMember[]
  visible: boolean
  workspaceRoot?: string
  report: GroupSeatRegistry['report']
}) {
  const bridges = useMemo(
    () => members.filter((member) => member.sessionId !== undefined && member.sessionId !== ''),
    [members],
  )
  return (
    <>
      {bridges.map((member) => (
        <GroupSeatBridge
          key={`${member.id}:${member.sessionId}`}
          member={member}
          visible={visible}
          workspaceRoot={workspaceRoot}
          report={report}
        />
      ))}
    </>
  )
}
