import { useState, type ReactNode } from 'react'

import type { Session } from '../client/types/session'
import { Badge, Button, Menu, type MenuAnchor } from '../ui'
import {
  sessionActionAvailability,
  sessionStatusHint,
  sessionStatusReason,
  sessionStatusTone,
  type SessionActionKind,
  type SessionTranslate,
} from './session-status'

export type SessionStatusAction = SessionActionKind | 'close' | 'retry'

export interface SessionStatusLabels {
  loading: string
  loadFailedTitle: string
  restartFresh: string
  closeTab: string
  moreActions: string
  retry: string
  remove: string
  stop: string
  resume: string
  hostOffline: string
}

export interface SessionStatusViewProps {
  variant: 'page' | 'compact'
  session: Session | null
  fallbackState: Session['state']
  title: string
  isAdmin: boolean
  hostOffline?: boolean
  loading?: boolean
  loadError?: string | null
  pendingAction?: SessionActionKind | 'close' | null
  labels: SessionStatusLabels
  context?: string
  illustration?: ReactNode
  translate: SessionTranslate
  onAction: (action: SessionStatusAction) => void
}

export interface SessionActionButtonsProps {
  session: Session
  isAdmin: boolean
  pendingAction?: SessionActionKind | 'close' | null
  labels: SessionStatusLabels
  translate: SessionTranslate
  disabled?: boolean
  onAction: (action: SessionStatusAction) => void
  includeClose?: boolean
  includeStop?: boolean
  /** Bot chats only ever Stop or Resume; no fresh restart or per-chat removal. */
  allowRestart?: boolean
  allowRemove?: boolean
}

/** Lifecycle buttons shared by the status page, inspector, and notice row. */
export function SessionActionButtons({
  session,
  isAdmin,
  pendingAction = null,
  labels,
  translate: _translate,
  disabled = false,
  onAction,
  includeClose = false,
  includeStop = false,
  allowRestart = true,
  allowRemove = true,
}: SessionActionButtonsProps) {
  const availability = sessionActionAvailability(session, { isAdmin })
  const busy = pendingAction !== null
  const blocked = disabled || busy
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null)

  return (
    <>
      {includeStop && availability.stop ? (
        <Button
          size="sm"
          variant="ghost"
          loading={pendingAction === 'stop'}
          disabled={blocked}
          onClick={() => onAction('stop')}
        >
          {labels.stop}
        </Button>
      ) : null}
      {availability.resume ? (
        <Button
          size="sm"
          variant="primary"
          loading={pendingAction === 'resume'}
          disabled={blocked}
          onClick={() => onAction('resume')}
        >
          {labels.resume}
        </Button>
      ) : null}
      {availability.restart && allowRestart ? (
        <Button
          size="sm"
          variant={availability.resume ? 'ghost' : 'primary'}
          loading={pendingAction === 'restart'}
          disabled={blocked}
          onClick={() => onAction('restart')}
        >
          {labels.restartFresh}
        </Button>
      ) : null}
      {includeClose ? (
        <Button
          size="sm"
          variant="ghost"
          loading={pendingAction === 'close'}
          disabled={blocked}
          onClick={() => onAction('close')}
        >
          {labels.closeTab}
        </Button>
      ) : null}
      {availability.remove && allowRemove ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            aria-label={labels.moreActions}
            disabled={blocked}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setMenuAnchor({
                x: rect.left,
                y: rect.bottom + 4,
                element: event.currentTarget,
              })
            }}
          >
            ⋯
          </Button>
          <Menu
            open={menuAnchor !== null}
            anchor={menuAnchor}
            items={[{
              key: 'remove',
              label: labels.remove,
              danger: true,
              onSelect: () => {
                setMenuAnchor(null)
                onAction('remove')
              },
            }]}
            onClose={() => setMenuAnchor(null)}
            ariaLabel={labels.moreActions}
          />
        </>
      ) : null}
    </>
  )
}

/** Session reason, badge, context, and lifecycle actions. */
export function SessionStatusView({
  variant,
  session,
  fallbackState,
  title,
  isAdmin,
  hostOffline = false,
  loading = false,
  loadError = null,
  pendingAction = null,
  labels,
  context,
  illustration,
  translate,
  onAction,
}: SessionStatusViewProps) {
  const state = session?.state ?? fallbackState
  const reason = sessionStatusReason(session, fallbackState, translate)
  const tone = sessionStatusTone(state)
  const hint = session === null && loadError !== null
    ? ''
    : hostOffline
      ? labels.hostOffline
      : sessionStatusHint(session, isAdmin, translate)

  if (variant === 'compact') {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <Badge status={tone} text={reason.label} />
        <span className="min-w-0 truncate text-[11px] text-muted" title={context ?? title}>
          {context ?? title}
        </span>
        {loadError !== null && session === null ? (
          <span className="min-w-0 text-[11px] text-danger">{loadError}</span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {session !== null ? (
            <SessionActionButtons
              session={session}
              isAdmin={isAdmin}
              pendingAction={pendingAction}
              labels={labels}
              translate={translate}
              disabled={hostOffline}
              onAction={onAction}
              includeStop
            />
          ) : loading ? (
            <span className="text-[11px] text-muted">{labels.loading}</span>
          ) : loadError !== null ? (
            <Button size="sm" variant="ghost" onClick={() => onAction('retry')}>
              {labels.retry}
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
      <div className="w-full max-w-md rounded-lg border border-line bg-panel p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-panel-raised text-muted">
            {illustration}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 truncate text-[14px] font-semibold tracking-tight">{title}</h2>
              <Badge status={tone} text={reason.label} />
            </div>
            {context !== undefined ? (
              <p className="mt-0.5 truncate text-[11px] text-muted">{context}</p>
            ) : null}
          </div>
        </div>

        <div className="mt-4 space-y-1.5">
          {loading && session === null ? (
            <p className="text-[12px] text-muted">{labels.loading}</p>
          ) : loadError !== null && session === null ? (
            <>
              <p className="text-[12px] font-medium text-ink">{labels.loadFailedTitle}</p>
              <p className="text-[11.5px] leading-relaxed text-muted">{loadError}</p>
            </>
          ) : (
            <>
              {reason.detail !== '' ? (
                <p className="text-[12px] text-ink">{reason.detail}</p>
              ) : null}
              {loadError !== null ? (
                <p className="text-[11.5px] leading-relaxed text-warning">{loadError}</p>
              ) : null}
            </>
          )}
          {hint !== '' ? (
            <p className="text-[11px] leading-relaxed text-muted">{hint}</p>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {session !== null ? (
            <SessionActionButtons
              session={session}
              isAdmin={isAdmin}
              pendingAction={pendingAction}
              labels={labels}
              translate={translate}
              disabled={hostOffline}
              onAction={onAction}
              includeClose
            />
          ) : loadError !== null ? (
            <Button size="sm" variant="primary" onClick={() => onAction('retry')}>
              {labels.retry}
            </Button>
          ) : null}
          {session === null ? (
            <Button size="sm" variant="ghost" onClick={() => onAction('close')}>
              {labels.closeTab}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
