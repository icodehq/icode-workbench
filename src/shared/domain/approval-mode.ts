import type { HarnessId } from './harness'

/**
 * How much a session asks before it acts.
 *
 * `default` keeps every harness's own prompts. `unattended` launches the
 * harness's non-interactive mode for this one session; it never changes the
 * default for other sessions or for non-interactive work such as commit
 * messages and one-shot assistant calls.
 */
export const APPROVAL_MODES = ['default', 'unattended'] as const

export type ApprovalMode = (typeof APPROVAL_MODES)[number]

export const DEFAULT_APPROVAL_MODE: ApprovalMode = 'default'

/**
 * Only harnesses with a verified no-prompt launch mode belong here. Keep this
 * list exact: the catalog has many more entries, and an unknown flag would make
 * a session fail instead of starting.
 */
const START_WITHOUT_PROMPTS_HARNESSES: ReadonlySet<HarnessId> = new Set<HarnessId>([
  'claude',
  'codex',
  'opencode',
  'pi'
])

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return typeof value === 'string' && (APPROVAL_MODES as readonly string[]).includes(value)
}

export function supportsStartWithoutPrompts(harness: HarnessId): boolean {
  return START_WITHOUT_PROMPTS_HARNESSES.has(harness)
}

/**
 * The harness's own flags for a session.
 *
 * Claude Code always gets its bypass flag: iCode sessions are expected to run
 * without permission prompts. Codex deliberately keeps its workspace-write
 * sandbox: `--approve-for-me` automates review instead of disabling the
 * sandbox. Claude's bypass still needs the app-owned
 * `skipDangerousModePermissionPrompt` settings key to suppress its one-time
 * disclaimer; that key is supplied by the activity settings overlay, not here.
 */
export function startWithoutPromptsArgs(
  harness: HarnessId,
  mode: ApprovalMode = DEFAULT_APPROVAL_MODE
): string[] {
  if (harness === 'claude') return ['--dangerously-skip-permissions']
  if (mode !== 'unattended') return []
  switch (harness) {
    case 'codex':
      return ['--approve-for-me']
    case 'opencode':
      return ['--auto']
    case 'pi':
      return ['--approve']
    default:
      return []
  }
}
