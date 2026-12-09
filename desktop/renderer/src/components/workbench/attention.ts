import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import { translate as tr } from '../../i18n'

export type AttentionTone = 'danger' | 'warning' | 'success'

export interface AttentionReason {
  label: string
  tone: AttentionTone
  /** Lower sorts first. */
  priority: number
}

export interface AttentionItem {
  key: string
  host: Host
  session: Session
  label: string
  tone: AttentionTone
  priority: number
  /** Unix milliseconds used for the age label and tie-break. */
  at: number
}

/**
 * Why this session needs a person right now. Waiting and failures outrank a
 * finished, unread turn; everything else is running normally.
 */
export function attentionReason(session: Session): AttentionReason | null {
  if (session.state === 'failed') {
    return { label: tr('Failed'), tone: 'danger', priority: 0 }
  }
  const activity = session.activity
  if (activity?.state === 'waiting') {
    if (activity.attentionKind === 'permission') {
      return { label: tr('Needs permission'), tone: 'warning', priority: 1 }
    }
    if (activity.attentionKind === 'question') {
      return { label: tr('Needs an answer'), tone: 'warning', priority: 1 }
    }
    return { label: tr('Waiting for you'), tone: 'warning', priority: 1 }
  }
  if (activity?.unread === true) {
    if (activity.outcome === 'failed') {
      return { label: tr('Finished with errors'), tone: 'danger', priority: 2 }
    }
    return { label: tr('Finished'), tone: 'success', priority: 3 }
  }
  if (
    session.state === 'exited'
    && session.exitCode !== null
    && session.exitCode > 0
    && !session.exitRequested
  ) {
    return { label: tr('Stopped (exit {code})', { code: session.exitCode }), tone: 'warning', priority: 4 }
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
        at: session.activity?.since ?? (Date.parse(session.updatedAt) || 0),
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
