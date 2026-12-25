import type { Session } from '@shared/client/types/session'

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  antigravity: 'Antigravity',
  shell: 'Shell',
}

export function reviewHarnessLabel(harness: string): string {
  return HARNESS_LABELS[harness] ?? (harness || 'Unknown')
}

export type ReviewTargetKind = 'terminal' | 'chat'
export type ReviewTargetStatus = 'ready' | 'queued' | 'busy' | 'needs-input' | 'starting'

export interface ReviewTarget {
  session: Session
  kind: ReviewTargetKind
  harnessLabel: string
  title: string
  status: ReviewTargetStatus
  sendable: boolean
  disabledReason?: string
  recency: number
}

function sessionRecency(session: Session): number {
  const since = session.activity?.since
  if (typeof since === 'number' && Number.isFinite(since) && since > 0) return since
  const updated = Date.parse(session.updatedAt)
  return Number.isFinite(updated) ? updated : 0
}

/** Live agent sessions in this worktree that can receive a review batch. */
export function deriveReviewTargets(sessions: readonly Session[]): ReviewTarget[] {
  const targets: ReviewTarget[] = []
  for (const session of sessions) {
    if (session.harness === 'shell' || session.harness === '') continue
    const kind: ReviewTargetKind = session.kind === 'chat' ? 'chat' : 'terminal'
    let status: ReviewTargetStatus = 'ready'
    let sendable = true
    let disabledReason: string | undefined
    if (session.state === 'starting') {
      status = 'starting'
      sendable = false
      disabledReason = 'Starting'
    } else if (session.state !== 'live') {
      continue
    } else if (session.activity?.state === 'waiting') {
      status = 'needs-input'
      sendable = false
      if (session.activity.attentionKind === 'permission') disabledReason = 'Needs permission'
      else if (session.activity.attentionKind === 'question') disabledReason = 'Needs an answer'
      else disabledReason = 'Waiting for you'
    } else if (session.activity?.state === 'working') {
      if (kind === 'chat') {
        status = 'queued'
        sendable = true
      } else {
        status = 'busy'
        sendable = false
        disabledReason = 'Agent is working'
      }
    }
    targets.push({
      session,
      kind,
      harnessLabel: reviewHarnessLabel(session.harness),
      title: session.title,
      status,
      sendable,
      ...(disabledReason !== undefined ? { disabledReason } : {}),
      recency: sessionRecency(session),
    })
  }
  return targets.sort((left, right) => right.recency - left.recency)
}

/**
 * Pick the target a Finish review dialog starts with. A caller may supply the
 * session the reviewer was already looking at; otherwise the most recent
 * sendable target wins.
 */
export function pickDefaultReviewTarget(
  targets: readonly ReviewTarget[],
  preferredSessionId?: string | null,
): ReviewTarget | null {
  const preferred = preferredSessionId
    ? targets.find((target) => target.session.id === preferredSessionId)
    : undefined
  if (preferred?.sendable === true) return preferred
  return targets.find((target) => target.sendable) ?? preferred ?? targets[0] ?? null
}
