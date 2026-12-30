import type { Session } from '@shared/client/types/session'

export interface BotHarnessMismatch {
  chatHarness: string
  botHarness: string
}

/**
 * The Bot's saved harness and its active Home chat can diverge (for example
 * legacy data created before harness switches replaced chats). Never hide an
 * existing chat's real harness behind the Bot setting.
 */
export function homeHarnessMismatch(
  botHarness: string,
  home: Session | undefined,
): BotHarnessMismatch | null {
  if (home === undefined) return null
  const chatHarness = home.harness.trim()
  const configured = botHarness.trim()
  if (chatHarness === '' || configured === '' || chatHarness === configured) return null
  return { chatHarness, botHarness: configured }
}
