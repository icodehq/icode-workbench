import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import { translate as tr } from '@shared/i18n'

export type AttentionTone = 'danger' | 'warning' | 'success'

export interface AttentionReason {
  label: string
  tone: AttentionTone
  /** Lower sorts first. */
  priority: number
  /** Terminal states can be dismissed; live waiting states cannot. */
  dismissible: boolean
  /** Unix milliseconds of the event that raised this reason. */
  at: number
}

export interface AttentionItem {
  key: string
  host: Host
  session: Session
  label: string
  tone: AttentionTone
  priority: number
  dismissible: boolean
  /** Unix milliseconds used for the age label and tie-break. */
  at: number
}

export interface AttentionActions {
  open: (item: AttentionItem) => Promise<void>
  dismiss: (item: AttentionItem) => Promise<void>
}

function updatedAt(session: Session): number {
  return Date.parse(session.updatedAt) || 0
}

/** Terminal attention ages by the exit, never by a synthetic activity clock. */
function exitedAt(session: Session): number {
  return (session.exitedAt !== undefined && session.exitedAt !== null
    ? Date.parse(session.exitedAt)
    : Number.NaN) || updatedAt(session)
}

/**
 * Why this session needs a person right now. Waiting and failures outrank a
 * finished, unread turn; everything else is running normally.
 *
 * Acknowledged failures and unexpected exits are history, and signal exits
 * (128+N: SIGHUP, SIGINT, SIGTERM, ...) are how terminals and hosts close a
 * process, not agent failures. Neither raises attention.
 */
export function attentionReason(session: Session): AttentionReason | null {
  // Plain shell terminals are steered by the person typing in them; exits are
  // not agent outcomes and never need attention.
  if (session.harness === 'shell') return null
  if (session.state === 'failed') {
    if (session.attentionAcked === true) return null
    return {
      label: tr('Failed'),
      tone: 'danger',
      priority: 0,
      dismissible: true,
      at: exitedAt(session),
    }
  }
  const activity = session.activity
  if (activity?.state === 'waiting') {
    const at = activity.since > 0 ? activity.since : updatedAt(session)
    if (activity.attentionKind === 'permission') {
      return { label: tr('Needs permission'), tone: 'warning', priority: 1, dismissible: false, at }
    }
    if (activity.attentionKind === 'question') {
      return { label: tr('Needs an answer'), tone: 'warning', priority: 1, dismissible: false, at }
    }
    return { label: tr('Waiting for you'), tone: 'warning', priority: 1, dismissible: false, at }
  }
  if (activity?.unread === true) {
    const at = activity.since > 0 ? activity.since : updatedAt(session)
    if (activity.outcome === 'failed') {
      return { label: tr('Finished with errors'), tone: 'danger', priority: 2, dismissible: false, at }
    }
    return { label: tr('Finished'), tone: 'success', priority: 3, dismissible: false, at }
  }
  if (
    session.state === 'exited'
    && session.exitCode !== null
    && session.exitCode > 0
    && session.exitCode < 128
    && !session.exitRequested
  ) {
    if (session.attentionAcked === true) return null
    return {
      label: tr('Stopped (exit {code})', { code: session.exitCode }),
      tone: 'warning',
      priority: 4,
      dismissible: true,
      at: exitedAt(session),
    }
  }
  return null
}

export function buildAttentionItems(
  hosts: Host[],
  sessionsByHost: Record<string, Session[]>,
): AttentionItem[] {
  const items: AttentionItem[] = []
  for (const host of hosts) {
    if (!host.online) continue
    for (const session of sessionsByHost[host.id] ?? []) {
      const reason = attentionReason(session)
      if (reason === null) continue
      items.push({
        key: `${host.id}:${session.id}`,
        host,
        session,
        label: reason.label,
        tone: reason.tone,
        priority: reason.priority,
        dismissible: reason.dismissible,
        at: reason.at,
      })
    }
  }
  return items.sort((left, right) => (
    left.priority - right.priority
    || right.at - left.at
    || left.key.localeCompare(right.key)
  ))
}

export function relativeAge(at: number, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return tr('now')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return tr('{n}m', { n: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return tr('{n}h', { n: hours })
  return tr('{n}d', { n: Math.round(hours / 24) })
}
