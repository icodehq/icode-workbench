import { useMemo } from 'react'

import type { BotGroup } from '@shared/client/types/group'
import { buildGroupQueueView, type GroupSeatCollection } from '@shared/group/group-view-model'
import { ChatQueueCards } from '@shared/session/chat/queue/ChatQueueCards'
import { useT } from '../i18n'

export interface GroupQueueDockProps {
  group: BotGroup
  seats: GroupSeatCollection | undefined
  onSteer: (turnId: string) => Promise<void>
  onSendNow: (turnId: string) => Promise<void>
  onEdit: (turnId: string, text: string) => Promise<void>
  onDelete: (turnId: string) => Promise<void>
  onResume: (memberId: string) => Promise<void>
}

export function GroupQueueDock({
  group,
  seats,
  onSteer,
  onSendNow,
  onEdit,
  onDelete,
  onResume,
}: GroupQueueDockProps) {
  const t = useT()
  const queue = useMemo(() => buildGroupQueueView(group, seats), [group, seats])
  if (queue.count === 0) return null
  return (
    <div className="chat-dock flex flex-col gap-1.5" aria-label={t('Queue')} data-group-queue-count={queue.count}>
      {queue.seats.map((seat) => (
        <div key={seat.memberId} data-group-queue-member={seat.memberId}>
          <ChatQueueCards
            items={seat.items}
            pause={seat.pause}
            busy={seat.busy}
            canSteer={seat.canSteer}
            targetLabel={seat.memberName}
            translate={t}
            onEdit={(queueId, text) => onEdit(queueId, text)}
            onDelete={(queueId) => onDelete(queueId)}
            onSteer={(queueId) => onSteer(queueId)}
            onSend={(queueId) => onSendNow(queueId)}
            onResume={() => { void onResume(seat.memberId) }}
          />
        </div>
      ))}
    </div>
  )
}
