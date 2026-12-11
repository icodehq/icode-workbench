import type { Session } from '../client/types/session'

/** Session lifecycle actions exposed by the tree, inspector, and status page. */
export type SessionActionKind = 'stop' | 'resume' | 'restart' | 'remove'

export interface SessionActionAvailability {
  stop: boolean
  resume: boolean
  restart: boolean
  remove: boolean
}

export type SessionBadgeTone = 'success' | 'processing' | 'default' | 'error' | 'warning'

export type SessionTranslate = (
  key: string,
  vars?: Record<string, string | number>,
) => string

export function isTerminalSessionState(state: Session['state']): boolean {
  return state === 'exited' || state === 'failed' || state === 'unavailable'
}

/**
 * The server refuses actions on the wrong lifecycle state, and unattended
 * Resume/Restart are admin-only. This mirrors those rules so a status view only
 * offers actions that can succeed.
 */
export function sessionActionAvailability(
  session: Session,
  options: { isAdmin: boolean },
): SessionActionAvailability {
  const none: SessionActionAvailability = {
    stop: false,
    resume: false,
    restart: false,
    remove: false,
  }
  if (session.state === 'starting') return none
  if (session.state === 'live') return { ...none, stop: true }
  if (!isTerminalSessionState(session.state)) return none
  const canRelaunch =
    options.isAdmin || session.approvalMode !== 'unattended'
  return {
    stop: false,
    resume: canRelaunch && session.resumeAvailable,
    restart: canRelaunch,
    remove: true,
  }
}

export function sessionStatusTone(state: Session['state']): SessionBadgeTone {
  if (state === 'live') return 'success'
  if (state === 'starting') return 'processing'
  if (state === 'exited') return 'default'
  if (state === 'failed') return 'error'
  return 'warning'
}

export interface SessionStatusReason {
  label: string
  detail: string
}

/** Human reason and explanation for a session's lifecycle state. */
export function sessionStatusReason(
  session: Session | null,
  fallbackState: Session['state'],
  t: SessionTranslate,
): SessionStatusReason {
  const state = session?.state ?? fallbackState
  switch (state) {
    case 'unavailable':
      if (session?.error?.code === 'host_restarted') {
        return {
          label: t('Host restarted'),
          detail: t('The host restarted before this session could be recovered.'),
        }
      }
      return {
        label: t('Session unavailable.'),
        detail: t('No terminal is attached to this session.'),
      }
    case 'failed':
      return {
        label: t('Session failed.'),
        detail: session?.error?.message ?? '',
      }
    case 'exited':
      if (
        session?.exitCode !== null
        && session?.exitCode !== undefined
        && session.exitCode > 0
        && session.exitCode < 128
        && !session.exitRequested
      ) {
        return {
          label: t('Session stopped (exit {code}).', { code: session.exitCode }),
          detail: '',
        }
      }
      return { label: t('Session stopped.'), detail: '' }
    case 'starting':
      return { label: t('Session is starting.'), detail: '' }
    case 'live':
      return { label: t('Session is running.'), detail: '' }
  }
}

/** Extra explanation under the actions, or an empty string. */
export function sessionStatusHint(
  session: Session | null,
  isAdmin: boolean,
  t: SessionTranslate,
): string {
  if (session === null) return ''
  if (!isTerminalSessionState(session.state)) return ''
  if (!isAdmin && session.approvalMode === 'unattended') {
    return t('Only admins can resume or restart sessions without prompts.')
  }
  if (session.resumeAvailable) {
    return t('Resume continues the saved conversation. Terminal scrollback is not restored.')
  }
  return t('This harness cannot resume this session.')
}

/** Localized reason for a failed session snapshot fetch. */
export function describeSessionLoadError(
  error: { code?: string; message?: string } | null,
  t: SessionTranslate,
): string {
  switch (error?.code) {
    case 'host_offline':
      return t('The host is offline.')
    case 'host_timeout':
      return t('The host did not respond.')
    case 'session_not_found':
      return t('This session no longer exists.')
    default:
      return error?.message ?? t('Session details could not be loaded.')
  }
}
