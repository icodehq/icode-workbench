import { ApiError } from '@shared/client/api/client'
import type { Harness } from '@shared/client/types/harness'
import type { Provider } from '@shared/client/types/provider'
import type { ChatPermissionMode } from '@shared/client/types/session'
import type { Translator } from '../i18n'
import { readProviderPreference } from '@shared/workbench/provider-preference'

export const ALL_PERMISSION_MODES: readonly ChatPermissionMode[] = [
  'ask',
  'accept-edits',
  'auto',
  'full-access',
]

const PERMISSION_ORDER = ALL_PERMISSION_MODES

function isPermissionMode(value: string): value is ChatPermissionMode {
  return (PERMISSION_ORDER as readonly string[]).includes(value)
}

/**
 * Real permission choices for the selected harness. An adapter that reports no
 * modes accepts only full access on the server, so mirror that instead of
 * offering modes the host would reject.
 */
export function permissionModesFor(harness: Harness | undefined): ChatPermissionMode[] {
  const reported = harness?.capabilities.chatPermissionModes ?? []
  const modes: ChatPermissionMode[] = []
  for (const value of reported) {
    if (isPermissionMode(value) && !modes.includes(value)) modes.push(value)
  }
  return modes.length > 0 ? modes : ['full-access']
}

export function defaultPermissionMode(harness: Harness | undefined): ChatPermissionMode {
  const modes = permissionModesFor(harness)
  return modes.includes('ask') ? 'ask' : (modes[0] ?? 'full-access')
}

export function supportsInstructions(harness: Harness | undefined): boolean {
  return harness?.capabilities.chatInstructions === true
}

/** Distinct models configured by providers for this harness, plus any custom current value. */
export function modelOptionsFor(
  providers: readonly Provider[],
  harness: string,
  current = '',
): string[] {
  const models: string[] = []
  for (const provider of providers) {
    if (provider.harness !== harness) continue
    const model = provider.model.trim()
    if (model !== '' && !models.includes(model)) models.push(model)
  }
  const trimmed = current.trim()
  if (trimmed !== '' && !models.includes(trimmed)) models.push(trimmed)
  return models
}

/** Keep the current model only when a provider on the target harness offers it. */
export function resetModelForHarness(
  providers: readonly Provider[],
  harness: string,
  current: string,
): string {
  const trimmed = current.trim()
  if (trimmed === '') return ''
  return providers.some((entry) => entry.harness === harness && entry.model.trim() === trimmed)
    ? current
    : ''
}

/** An empty provider means the machine's own CLI configuration. */
export function providerMatchesHarness(
  providers: readonly Provider[],
  harness: string,
  providerId: string,
): boolean {
  if (providerId.trim() === '') return true
  return providers.some((entry) => entry.id === providerId && entry.harness === harness)
}

/** Reuse the same remembered provider choice new worktree chats make. */
export function defaultBotProviderId(providers: readonly Provider[], harness: string): string {
  const remembered = readProviderPreference(harness)
  if (remembered === '') return ''
  return providers.some((entry) => entry.id === remembered && entry.harness === harness)
    ? remembered
    : ''
}

/** Mirror the host's bot ID slug so the default workspace path stays predictable. */
export function slugifyBotName(value: string): string {
  let out = ''
  let lastUnderscore = false
  for (const char of value.trim().toLowerCase()) {
    const keep = (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')
    if (keep) {
      out += char
      lastUnderscore = false
      continue
    }
    if (!lastUnderscore && out !== '') out += '_'
    lastUnderscore = true
  }
  out = out.replace(/^_+|_+$/g, '')
  if (out === '') return 'bot'
  if (out.length > 32) out = out.slice(0, 32).replace(/^_+|_+$/g, '')
  return out === '' ? 'bot' : out
}

export function suggestedBotId(name: string, existingIds: readonly string[]): string {
  let base = `bot_${slugifyBotName(name)}`
  if (base.length > 56) base = base.slice(0, 56)
  const used = new Set(existingIds)
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}_${attempt + 1}`
    if (!used.has(candidate)) return candidate
  }
  return base
}

export function joinWorkspacePath(root: string, leaf: string): string {
  const trimmed = root.trim()
  if (trimmed === '') return ''
  const separator = trimmed.includes('\\') && !trimmed.startsWith('/') ? '\\' : '/'
  return `${trimmed.replace(/[\\/]+$/g, '')}${separator}${leaf}`
}

export function describeBotError(cause: unknown, fallback: string, t: Translator): string {
  if (cause instanceof ApiError) {
    switch (cause.code) {
      case 'bot_harness_switch_required':
        return cause.message !== ''
          ? cause.message
          : t('This bot has an active chat. Confirm switching agents to archive it and start a new chat.')
      case 'session_starting':
        return cause.message !== ''
          ? cause.message
          : t('A chat is still starting. Wait for it to finish or stop it, then try again.')
      case 'provider_invalid':
        return cause.message !== ''
          ? cause.message
          : t('The provider does not match this bot’s agent. Choose a matching provider in Bot settings.')
      case 'unsupported_permission_mode':
        return cause.message !== ''
          ? cause.message
          : t('This agent does not support the selected permission mode.')
      case 'bot_conflict':
        return cause.message !== ''
          ? cause.message
          : t('That workspace path is already used by another bot.')
      case 'bot_not_found':
        return t('This bot no longer exists.')
      case 'worktree_not_found':
        return t('The worktree no longer exists.')
      case 'host_offline':
        return t('The host is offline or unavailable.')
      case 'host_timeout':
        return t('The host request timed out.')
      case 'host_unsupported':
        return cause.message !== ''
          ? cause.message
          : t('Update the host to browse Bot files.')
      case 'path_not_found':
        return t('This file or folder no longer exists.')
      case 'file_too_large':
        return t('This file is too large to preview.')
      case 'unsupported_media':
        return t('This file can’t be previewed.')
      default:
        return cause.message !== '' ? cause.message : fallback
    }
  }
  if (cause instanceof Error && cause.message !== '') return cause.message
  return fallback
}
