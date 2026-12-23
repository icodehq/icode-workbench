import { memo } from 'react'
import ReactMarkdown from 'react-markdown'

import type { ChatRow } from '@shared/chat/projection'
import { useT } from '@shared/i18n'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'
import { Badge } from '@shared/ui'
import { workerStatusLabel, workerStatusTone } from '@shared/bot/worker-status'

import { ChatMarkdownRowContext, chatMarkdownComponents } from '../actions/ChatCodeBlock'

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
  const status = translate(workerStatusLabel({ status: row.status, waitReason: row.waitReason }))
  return (
    <div className="chat-worker-report" data-worker-id={row.workerId} data-worker-status={row.status}>
      <div className="chat-worker-header">
        <Badge status={workerStatusTone(row.status)} />
        <span className="chat-worker-kicker">{translate('Worker report')}</span>
        <span className="chat-worker-title" title={row.title}>{row.title}</span>
        {row.workerId !== '' ? <span className="chat-worker-id">{row.workerId}</span> : null}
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
    </div>
  )
})
