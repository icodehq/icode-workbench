import type { BotWorker, BotWorkerPendingRequest } from '@shared/client/types/worker'
import type { ChatRequest } from '@shared/client/types/chat'
import { respondBotWorker } from '@shared/client/api/workers'
import { ChatRequestCard } from '@shared/session/chat/dock/ChatRequestCard'
import { requestPayload } from '@shared/session/chat/dock/request-payload'
import { isWaitingWorker, workerBranchLabel } from '@shared/bot/worker-status'
import { useT } from '../i18n'

export interface BotWorkerRequestStackProps {
  hostId: string
  botId: string
  botName: string
  coordinatorApprovals: boolean
  workers: BotWorker[]
  onWorkerUpdated: (worker: BotWorker) => void
  onRefresh: () => void
}

function requestFrom(worker: BotWorker, pending: BotWorkerPendingRequest): ChatRequest {
  return {
    requestId: pending.requestId,
    turnId: pending.turnId,
    kind: pending.kind,
    state: 'pending',
    payload: pending.payload,
    createdAt: worker.updatedAt,
  }
}

export function BotWorkerRequestStack({
  hostId,
  botId,
  botName,
  coordinatorApprovals,
  workers,
  onWorkerUpdated,
  onRefresh,
}: BotWorkerRequestStackProps) {
  const t = useT()
  const pending = workers.filter((worker) => isWaitingWorker(worker) && worker.pendingRequest !== undefined)
  if (pending.length === 0) return null
  return (
    <div className="chat-dock flex flex-col gap-2">
      {pending.map((worker) => {
        const request = requestFrom(worker, worker.pendingRequest!)
        const payload = requestPayload(request)
        const tool = typeof payload.tool === 'string'
          ? payload.tool
          : typeof payload.name === 'string'
            ? payload.name
            : ''
        const label = request.kind === 'question'
          ? t('Worker question')
          : tool !== ''
            ? t('Worker approval · {tool}', { tool })
            : t('Worker approval')
        const meta = (
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted">
            <span className="min-w-0 truncate font-medium text-ink">{worker.title}</span>
            <span className="min-w-0 truncate font-mono text-[10px] text-faint">
              {[worker.repoName, workerBranchLabel(worker)].filter((value) => value !== undefined && value !== '').join(' · ')}
            </span>
          </div>
        )
        const noteText = request.kind === 'question'
          ? worker.pendingRequest?.coordinatorNote !== undefined && worker.pendingRequest.coordinatorNote !== ''
            ? t("Nova can't answer this from your request: {reason}", { reason: worker.pendingRequest.coordinatorNote })
            : t('Nova is checking your task. You can answer now; first answer wins.')
          : worker.pendingRequest?.personOnly === true
            ? t('Only you can answer this request.')
            : coordinatorApprovals
              ? t('{name} may allow once with a reason; first answer wins. Allow for session and person-only prompts still require you.', { name: botName })
              : t('{name} can deny with a reason, but only you can allow. Allow for session always requires you.', { name: botName })
        const note = (
          <div className="mt-2 text-[10.5px] leading-relaxed text-muted">
            {worker.hostOnline ? noteText : t('The worker host is offline. Try again when it reconnects.')}
          </div>
        )
        const respond = async (input: Parameters<typeof respondBotWorker>[3]): Promise<void> => {
          try {
            const result = await respondBotWorker(hostId, botId, worker.id, input)
            onWorkerUpdated(result.worker)
            onRefresh()
          } catch (cause) {
            onRefresh()
            throw cause
          }
        }
        return (
          <div key={worker.id} className="flex flex-col gap-1">
            <ChatRequestCard
              request={request}
              translate={t}
              label={label}
              meta={meta}
              note={note}
              alwaysLabel={t('Allow for session')}
              hideAlways={payload.allowAlways === false}
              onPermission={(decision) => respond({ requestId: request.requestId, decision })}
              onQuestion={(answers) => respond({ requestId: request.requestId, answers })}
            />
          </div>
        )
      })}
    </div>
  )
}
