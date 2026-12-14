import type { Session } from '@shared/client/types/session'
import { attentionReason, relativeAge } from '@shared/workbench/attention'
import { sessionPrimaryLabel, sessionStateLabel } from '@shared/workbench/tree-model'
import { translate } from '../i18n'

export type SessionTone = 'accent' | 'warning' | 'danger' | 'success' | 'muted'

export interface SessionSummary {
  title: string
  detail: string
  tone: SessionTone
  /** This session is in the attention queue. */
  attention: boolean
  /** Live or starting; used by the Running filter. */
  running: boolean
  age: string
}

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  shell: 'Shell',
}

export function harnessLabel(harness: string): string {
  return HARNESS_LABELS[harness] ?? (harness || 'Unknown')
}

function toneForAttention(tone: 'danger' | 'warning' | 'success'): SessionTone {
  if (tone === 'danger') return 'danger'
  if (tone === 'warning') return 'warning'
  return 'success'
}

export function sessionSummary(session: Session, now = Date.now()): SessionSummary {
  const title = sessionPrimaryLabel(session)
  const reason = attentionReason(session)
  const activity = session.activity
  const updatedAt = Date.parse(session.updatedAt)
  const at = activity?.since ?? (Number.isFinite(updatedAt) ? updatedAt : 0)
  const age = at > 0 ? relativeAge(at, now) : ''
  const running = session.state === 'live' || session.state === 'starting'

  if (reason !== null) {
    return {
      title,
      detail: reason.label,
      tone: toneForAttention(reason.tone),
      attention: true,
      running,
      age,
    }
  }
  if (session.state === 'live') {
    const detail = activity?.state === 'working'
      ? activity.workingMode === 'monitoring'
        ? translate('Monitoring background tasks')
        : activity.toolName !== null
          ? translate('Running {tool}', { tool: activity.toolName })
          : translate('Working')
      : sessionStateLabel(session.state)
    return { title, detail, tone: 'accent', attention: false, running, age }
  }
  if (session.state === 'starting') {
    return {
      title,
      detail: sessionStateLabel(session.state),
      tone: 'accent',
      attention: false,
      running,
      age,
    }
  }
  if (session.state === 'exited') {
    const detail = session.exitCode !== null && session.exitCode > 0 && !session.exitRequested
      ? translate('Stopped (exit {code})', { code: session.exitCode })
      : translate('Stopped')
    return { title, detail, tone: 'muted', attention: false, running: false, age }
  }

  return {
    title,
    detail: sessionStateLabel(session.state),
    tone: session.state === 'failed' ? 'danger' : 'warning',
    attention: false,
    running: false,
    age,
  }
}
