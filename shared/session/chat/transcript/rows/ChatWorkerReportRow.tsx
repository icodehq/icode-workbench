import { createContext, memo, useContext } from 'react'
import ReactMarkdown from 'react-markdown'

import type { ChatRow } from '@shared/chat/projection'
import { useT } from '@shared/i18n'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'
import { Badge, Button } from '@shared/ui'
import { formatWorkerDuration, workerStatusLabel, workerStatusTone } from '@shared/bot/worker-status'

import { ChatMarkdownRowContext, chatMarkdownComponents } from '../actions/ChatCodeBlock'

export interface ChatWorkerReportActions {
  openWorker: (workerId: string, view: 'session' | 'review') => void
  canOpen?: (workerId: string) => boolean
  canReview?: (workerId: string) => boolean
  cleanUp?: (workerId: string) => void
  canCleanUp?: (workerId: string) => boolean
}

export const ChatWorkerReportActionsContext = createContext<ChatWorkerReportActions | null>(null)

const WorkerReportMarkdown = memo(function WorkerReportMarkdown({
  text,
  rowKey,
}: {
  text: string
  rowKey: string
}) {
  return (
    <div className="chat-markdown" data-chat-quote-source="">
      <ChatMarkdownRowContext.Provider value={rowKey}>
        <ReactMarkdown
          remarkPlugins={markdownRemarkPlugins}
          rehypePlugins={markdownRehypePlugins}
          components={chatMarkdownComponents}
        >
          {text}
        </ReactMarkdown>
      </ChatMarkdownRowContext.Provider>
    </div>
  )
})

export const ChatWorkerReportRow = memo(function ChatWorkerReportRow({
  row,
}: {
  row: Extract<ChatRow, { kind: 'worker-report' }>
}) {
  const translate = useT()
  const actions = useContext(ChatWorkerReportActionsContext)
  const status = translate(workerStatusLabel({ status: row.status, waitReason: row.waitReason }))
  const showOpenActions = actions !== null && row.workerId !== ''
    && (actions.canOpen?.(row.workerId) ?? true)
  const showReview = showOpenActions && (actions.canReview?.(row.workerId) ?? true)
  const showCleanUp = actions !== null && row.workerId !== ''
    && actions.cleanUp !== undefined
    && (actions.canCleanUp?.(row.workerId) ?? true)
  const showActions = showOpenActions || showCleanUp
  const hasStats = row.filesChanged !== undefined || row.additions !== undefined || row.deletions !== undefined
  return (
    <div className="chat-worker-report" data-worker-id={row.workerId} data-worker-status={row.status}>
      <div className="chat-worker-header">
        <Badge status={workerStatusTone(row.status)} />
        <span className="chat-worker-kicker">{translate('Worker report')}</span>
        <span className="chat-worker-title" title={row.title}>{row.title}</span>
        {row.durationMs !== undefined && row.durationMs > 0 ? (
          <span className="chat-worker-id">{formatWorkerDuration(row.durationMs)}</span>
        ) : row.workerId !== '' ? (
          <span className="chat-worker-id">{row.workerId}</span>
        ) : null}
      </div>
      {row.repo !== '' || row.branch !== '' || row.status !== 'completed' ? (
        <div className="chat-worker-meta">
          <span>{status}</span>
          {row.repo !== '' ? <span>{row.repo}</span> : null}
          {row.branch !== '' ? <span>{row.branch}</span> : null}
          {row.waitReason !== undefined && row.status === 'waiting' && row.waitReason !== 'permission' && row.waitReason !== 'question' ? (
            <span>{row.waitReason}</span>
          ) : null}
        </div>
      ) : null}
      {row.error !== undefined && row.error !== '' ? (
        <div className="chat-worker-error">{row.error}</div>
      ) : null}
      {row.report !== '' ? (
        <div className="chat-worker-body">
          <WorkerReportMarkdown text={row.report} rowKey={row.id} />
        </div>
      ) : row.status === 'completed' ? (
        <div className="chat-worker-empty">{translate('The worker finished without a final message.')}</div>
      ) : null}
      {hasStats ? (
        <div className="chat-worker-stats">
          {row.filesChanged !== undefined ? (
            <span>{translate('{count} files changed', { count: row.filesChanged })}</span>
          ) : null}
          {row.additions !== undefined ? <span className="add">+{row.additions}</span> : null}
          {row.deletions !== undefined ? <span className="del">−{row.deletions}</span> : null}
        </div>
      ) : null}
      {showActions ? (
        <div className="chat-worker-actions">
          {showReview ? (
            <Button size="sm" onClick={() => actions.openWorker(row.workerId, 'review')}>
              {translate('Review changes')}
            </Button>
          ) : null}
          {showOpenActions ? (
            <Button size="sm" variant="ghost" onClick={() => actions.openWorker(row.workerId, 'session')}>
              {translate('Open worker')}
            </Button>
          ) : null}
          {showCleanUp ? (
            <Button size="sm" variant="ghost" onClick={() => actions.cleanUp?.(row.workerId)}>
              {translate('Clean up…')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
