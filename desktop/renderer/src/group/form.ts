import { ApiError } from '@shared/client/api/client'
import type { Translator } from '../i18n'

/** Map group API errors and host RPC codes to readable messages. */
export function describeGroupError(cause: unknown, fallback: string, t: Translator): string {
  if (cause instanceof ApiError) {
    switch (cause.code) {
      case 'group_not_found':
        return t('This group no longer exists.')
      case 'group_member_conflict':
        return cause.message !== ''
          ? cause.message
          : t('That bot is already in this room.')
      case 'group_last_local_member':
        return t('A group needs at least one bot on this computer.')
      case 'group_conflict':
        return cause.message !== '' ? cause.message : t('The room could not be updated.')
      case 'host_offline':
        return t('The host is offline or unavailable.')
      case 'host_timeout':
        return t('The host request timed out.')
      case 'host_unsupported':
        return t('Update the host to use group rooms.')
      case 'chat_request_resolved':
        return t('This request was already answered.')
      case 'bot_not_found':
        return t('This bot no longer exists.')
      case 'session_not_found':
        return t('The member session was not found.')
      case 'path_not_found':
        return t('This file or folder no longer exists.')
      case 'file_too_large':
        return t('This file is too large to preview.')
      case 'unsupported_media':
        return t('This file can’t be previewed.')
      case 'invalid_request':
        return cause.message !== '' ? cause.message : fallback
      case 'not_found':
        return t('This item no longer exists.')
      default:
        if (cause.message !== '') return cause.message
        break
    }
    if (cause.status === 401 || cause.status === 403) {
      return cause.message !== '' ? cause.message : t('You don’t have permission to do that.')
    }
    if (cause.status >= 500) {
      return cause.message !== '' ? cause.message : fallback
    }
  }
  if (cause instanceof Error && cause.message !== '') return cause.message
  return fallback
}
