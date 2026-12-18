import type { SessionSummary } from '../transport/tree'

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

function updatedAt(session: SessionSummary): number {
  return Date.parse(session.updatedAt) || 0
}

/** Terminal attention ages by the exit, never by a synthetic activity clock. */
function exitedAt(session: SessionSummary): number {
  return (session.exitedAt !== undefined && session.exitedAt !== null
    ? Date.parse(session.exitedAt)
    : Number.NaN) || updatedAt(session)
}

/**
 * Why this session needs a person right now, mirroring the desktop rules in
 * shared/workbench/attention.ts: waiting and failures outrank a finished,
 * unread turn; signal exits and acknowledged failures never raise attention.
 */
export function attentionReason(session: SessionSummary): AttentionReason | null {
  if (session.harness === 'shell') return null
  if (session.state === 'failed') {
    if (session.attentionAcked === true) return null
    return { label: 'Failed', tone: 'danger', priority: 0, dismissible: true, at: exitedAt(session) }
  }
  const activity = session.activity
  if (activity?.state === 'waiting') {
    const at = activity.since !== undefined && activity.since > 0 ? activity.since : updatedAt(session)
    if (activity.attentionKind === 'permission') {
      return { label: 'Needs permission', tone: 'warning', priority: 1, dismissible: false, at }
    }
    if (activity.attentionKind === 'question') {
      return { label: 'Needs an answer', tone: 'warning', priority: 1, dismissible: false, at }
    }
    return { label: 'Waiting for you', tone: 'warning', priority: 1, dismissible: false, at }
  }
  if (activity?.unread === true) {
    const at = activity.since !== undefined && activity.since > 0 ? activity.since : updatedAt(session)
    if (activity.outcome === 'failed') {
      return { label: 'Finished with errors', tone: 'danger', priority: 2, dismissible: false, at }
    }
    return { label: 'Finished', tone: 'success', priority: 3, dismissible: false, at }
  }
  if (
    session.state === 'exited'
    && session.exitCode !== undefined
    && session.exitCode !== null
    && session.exitCode > 0
    && session.exitCode < 128
    && session.exitRequested !== true
  ) {
    if (session.attentionAcked === true) return null
    return {
      label: `Stopped (exit ${String(session.exitCode)})`,
      tone: 'warning',
      priority: 4,
      dismissible: true,
      at: exitedAt(session),
    }
  }
  return null
}

export function relativeAge(at: number, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}
