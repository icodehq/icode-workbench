import { ApiError } from '../client/api/client'
import {
  restartSession,
  resumeSession,
  stopSession,
  type SessionLaunchResult,
} from '../client/api/sessions'
import type { SessionActionKind, SessionTranslate } from './session-status'

/** Run one lifecycle action and normalize its launch result. */
export async function runSessionLifecycle(
  action: 'stop' | 'resume' | 'restart',
  hostId: string,
  sessionId: string,
): Promise<SessionLaunchResult> {
  if (action === 'stop') {
    const { session } = await stopSession(hostId, sessionId)
    return { session, warnings: null }
  }
  const result = action === 'resume'
    ? await resumeSession(hostId, sessionId)
    : await restartSession(hostId, sessionId)
  return { session: result.session, warnings: result.warnings ?? null }
}

/** Localized lifecycle failure, matching the tree menu's error copy. */
export function describeSessionActionError(
  action: SessionActionKind,
  title: string,
  cause: unknown,
  t: SessionTranslate,
): string {
  const verb = action === 'stop'
    ? t('Stop')
    : action === 'resume'
      ? t('Resume')
      : action === 'restart'
        ? t('Restart')
        : t('Remove…')
  if (cause instanceof ApiError) {
    const base = (() => {
      switch (cause.code) {
        case 'session_live':
          return t('This session is already running.')
        case 'session_starting':
          return t('This session is starting. Try again shortly.')
        case 'session_not_live':
          return t('This session is not running.')
        case 'session_not_found':
          return t('This session no longer exists.')
        case 'forbidden':
          return t('Only admins can resume or restart sessions without prompts.')
        case 'host_offline':
          return t('The host is offline or unavailable.')
        case 'host_timeout':
          return t('The host request timed out.')
        case 'host_busy':
          return t('The host is busy. Try again.')
        case 'launch_failed':
          return cause.message !== ''
            ? cause.message
            : t('The session could not be started.')
        default:
          return cause.message
      }
    })()
    const reason = cause.requestId !== undefined && cause.requestId !== ''
      ? t('{reason} (request ID: {id})', { reason: base, id: cause.requestId })
      : base
    return t('{verb} “{title}” failed. {reason}', { verb, title, reason })
  }
  return `${verb} “${title}” failed. ${cause instanceof Error ? cause.message : t('Unable to reach the host.')}`
}
